import { describe, expect, test } from "bun:test";

import { Result } from "@ryot-io/plugin-kit/effect";
import type { ReportingSelection } from "@ryot-io/plugin-kit/schema";
import { reportingArguments } from "@ryot-io/ryotql-recipes/reporting-parameters";
import { bindRecipe, recipeResponse } from "@ryot-io/ryotql-recipes/test-utils";
import { validateRyotQLDocument } from "@ryot-io/ryotql/validator";
import { it } from "@ryot-io/testing/effect-test";

import { reportingSelectionResponse } from "../tests/client/analytics-fixture";
import { mediaAnalyticsRankingRecipe, mediaAnalyticsSummaryRecipe } from "./analytics-recipes";
import { consumptionRollup } from "./consumption-rollup";

const selection: ReportingSelection = {
	grouping: "day",
	comparison: "previous-period",
	range: { days: 30, kind: "rolling" },
};
const input = { selection, reference: { kind: "self" } } as const;
const aggregate = (items: readonly unknown[]) => ({
	items,
	type: "aggregate",
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});
const rows = (items: readonly unknown[], nextCursor: null | string = null) => ({
	items,
	type: "rows",
	pageInfo: { limit: 100, nextCursor, hasMore: nextCursor !== null },
});
const validate = (document: Parameters<typeof validateRyotQLDocument>[0]) =>
	validateRyotQLDocument(document, {
		type: "user",
		firstParty: false,
		audience: "plugin",
		accessClass: "standard",
	}).error;
const zeros = Object.fromEntries(consumptionRollup.measures.map(({ name }) => [name, 0]));

describe("Media analytics recipes", () => {
	test.each([false, true])("preserves decoded previous-period totals (empty: %s)", (empty) => {
		const bookName = { namespace: "plugin1", key: "entity-schema.book.name" };
		const recipe = mediaAnalyticsSummaryRecipe({ reference: input.reference });
		const types = empty
			? []
			: [{ ...zeros, activeDays: 2, mediaType: "book", distinctTitles: 1, pagesRecorded: 42 }];
		const reviews = empty
			? []
			: [{ rated: 1, reviews: 1, label: bookName, mediaType: "book", averageRating: 80 }];
		const previous = {
			reviews,
			activeDays: empty ? 0 : 2,
			types: types.map((row) => ({ ...row, label: bookName })),
		};
		const report = Result.getOrThrow(
			recipe.decode(
				recipeResponse(recipe, {
					currentTypes: aggregate([]),
					currentReviews: aggregate([]),
					previousTypes: aggregate(types),
					undated: aggregate([{ count: 0 }]),
					previousReviews: aggregate(reviews),
					labels: rows([{ slug: "book", label: bookName }]),
					currentActiveDays: aggregate([{ activeDays: 0 }]),
					processing: aggregate([{ failed: 0, pending: 0 }]),
					selection: reportingSelectionResponse(reportingArguments(selection)),
					previousActiveDays: aggregate([{ activeDays: previous.activeDays }]),
				}),
			),
		);
		expect(report.previous).toEqual<unknown>(previous);
	});
	it("decodes ranked titles with their next page cursor", () => {
		const recipe = bindRecipe(
			mediaAnalyticsRankingRecipe({ reference: input.reference }),
			{
				...reportingArguments(selection),
				mediaType: "show-episode",
				after: "opaque-ranking-cursor",
			},
			{ now: new Date("2026-10-29T12:00:00Z"), reportingTimeZone: "America/New_York" },
		);
		expect(validate(recipe.document)).toBeNull();
		const item = {
			name: "Parent",
			mediaType: "show",
			entityId: "parent",
			titleCompletions: 1,
			activeObservations: 0,
			episodeCompletions: 0,
		};
		const result = Result.getOrThrow(
			recipe.decode(
				recipeResponse(recipe, {
					labels: rows([
						{ slug: "show", label: { namespace: "plugin1", key: "entity-schema.show.name" } },
					]),
					ranking: {
						items: [item],
						type: "aggregate",
						pageInfo: { limit: 100, hasMore: true, nextCursor: "next-opaque" },
					},
				}),
			),
		);
		expect(result.items[0]).toEqual({
			name: "Parent",
			mediaType: "show",
			entityId: "parent",
			titleCompletions: 1,
			activeObservations: 0,
			episodeCompletions: 0,
			label: { namespace: "plugin1", key: "entity-schema.show.name" },
		});
		expect(result.pageInfo.nextCursor).toBe("next-opaque");
	});
});
