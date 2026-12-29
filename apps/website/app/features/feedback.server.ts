import { feedbackLimit, feedbackReasons } from "@ryot-io/product-facts/feedback";
import { and, asc, count, desc, eq, isNull, sql } from "drizzle-orm";
import { Effect, Struct } from "effect";
import { z } from "zod";

import { documentationFeedback as feedback } from "~/drizzle/schema.server";
import type { Database } from "~/server/database.server";
import { fromPromise } from "~/server/effect.server";

const page = z
	.string()
	.max(200)
	.regex(/^\/(?:[a-z0-9-]+(?:\/[a-z0-9-]+)*)?$/);
const reason = z.literal(Struct.keys(feedbackReasons));
export const submission = z.discriminatedUnion("helpful", [
	z.strictObject({ page, helpful: z.literal(true) }),
	z.strictObject({
		page,
		helpful: z.literal(false),
		reason: reason.optional(),
		comment: z.string().trim().min(1).max(feedbackLimit).optional(),
	}),
]);

export const receiveFeedback = Effect.fn(function* (db: Database, input: unknown) {
	const parsed = submission.safeParse(input);
	if (!parsed.success) {
		return 400;
	}
	yield* fromPromise(() => db.insert(feedback).values(parsed.data));
	return 204;
});

export const listFeedback = Effect.fn(function* (db: Database, params: URLSearchParams) {
	const selectedPage = page.safeParse(params.get("page")).data;
	const selectedReason = reason.safeParse(params.get("reason")).data;

	const negative = sql<number>`count(*) filter (where not ${feedback.helpful})`.mapWith(Number);
	const summaries = yield* fromPromise(() =>
		db
			.select({ negative, total: count(), page: feedback.page })
			.from(feedback)
			.groupBy(feedback.page)
			.orderBy(desc(negative), asc(feedback.page)),
	);
	const pending = yield* fromPromise(() =>
		db
			.select()
			.from(feedback)
			.where(
				and(
					eq(feedback.helpful, false),
					isNull(feedback.reviewedAt),
					selectedPage ? eq(feedback.page, selectedPage) : undefined,
					selectedReason ? eq(feedback.reason, selectedReason) : undefined,
				),
			)
			.orderBy(asc(feedback.createdAt))
			.limit(50),
	);
	return { pending, summaries, selectedPage, selectedReason };
});

export const reviewFeedback = Effect.fn(function* (db: Database, form: FormData) {
	const id = z.uuid().safeParse(form.get("id"));
	if (!id.success) {
		return yield* Effect.fail(new Response(null, { status: 400 }));
	}
	yield* fromPromise(() =>
		db
			.update(feedback)
			.set({ reviewedAt: sql`now()` })
			.where(and(eq(feedback.id, id.data), isNull(feedback.reviewedAt))),
	);
	return null;
});
