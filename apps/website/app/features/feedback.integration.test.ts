import { expect } from "bun:test";

import { postgresTestSetup } from "@ryot-io/testing/postgres-container";
import { randomUuid } from "@ryot-io/testing/random";
import { Context, Effect, Layer } from "effect";
import postgres from "postgres";

import { websiteTest } from "../../tests/e2e/support/test";
import { type Database, runMigrations, websiteDatabase } from "../server/database.server";
import { fromPromise } from "../server/effect.server";
import { listFeedback, receiveFeedback, reviewFeedback } from "./feedback.server";

const FeedbackDatabase = Context.Service<Database>("@ryot-io/website/feedback/FeedbackDatabase");

const feedbackDatabase = Layer.effect(
	FeedbackDatabase,
	Effect.gen(function* () {
		const url = yield* postgresTestSetup({ label: "feedback" });
		const admin = yield* Effect.acquireRelease(
			Effect.sync(() => postgres(url)),
			(sql) => Effect.promise(() => sql.end()),
		);
		const name = yield* randomUuid;
		yield* Effect.acquireRelease(
			fromPromise(() => admin`create database ${admin(name)}`),
			() => Effect.promise(() => admin`drop database ${admin(name)}`),
		);
		const db = yield* Effect.acquireRelease(
			Effect.sync(() => websiteDatabase(new URL("/" + name, url).href)),
			(client) => Effect.promise(() => client.$client.end()),
		);
		yield* runMigrations(db);
		return db;
	}),
);

websiteTest((suite) =>
	suite.layer(feedbackDatabase, { timeout: "2 minutes" })((test) =>
		test.effect(
			"reviews a filtered response without hiding other feedback or losing its rating",
			() =>
				Effect.gen(function* () {
					const db = yield* FeedbackDatabase;
					const rating = { helpful: false, page: "/media", reason: "broken" };
					expect(yield* receiveFeedback(db, { ...rating, page: "/media?q=private" })).toBe(400);
					for (const row of [
						rating,
						{ ...rating, page: "/fitness" },
						{ ...rating, reason: "unclear" },
						{ helpful: true, page: "/media" },
					]) {
						expect(yield* receiveFeedback(db, row)).toBe(204);
					}
					const filters = new URLSearchParams({ page: rating.page, reason: rating.reason });
					const result = yield* listFeedback(db, filters);
					expect(result.pending).toHaveLength(1);
					expect(result.pending[0]).toMatchObject(rating);
					const form = new FormData();
					expect(yield* Effect.flip(reviewFeedback(db, form))).toMatchObject({ status: 400 });
					form.set("id", result.pending[0].id);
					yield* reviewFeedback(db, form);
					const after = yield* listFeedback(db, new URLSearchParams());
					expect(after.summaries).toEqual([
						{ total: 3, negative: 2, page: "/media" },
						{ total: 1, negative: 1, page: "/fitness" },
					]);
					expect(after.pending).toHaveLength(2);
					expect((yield* listFeedback(db, filters)).pending).toHaveLength(0);
				}),
		),
	),
);
