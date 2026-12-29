import { describe, expect, it } from "bun:test";

import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import {
	flatFixtureRecipes,
	flatUngroupedFixtureRecipes,
} from "../tests/client/flat-media/recipes";

const singleRows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 1, hasMore: false, nextCursor: null });

const activityRows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(
		items.map((item) => ({ position: null, consumptionProcessing: "ready", ...item })),
		{ limit: 60, hasMore: false, nextCursor: null },
	);
const SUMMARY_RECIPE = bindRecipe(
	flatFixtureRecipes.summaryRecipe({ reference: { kind: "self" } }),
	{ entityId: "media-1" },
);
const ACTIVITY_RECIPE = bindRecipe(
	flatFixtureRecipes.activityRecipe({ reference: { kind: "self" } }),
	{ entityId: "media-1" },
);

describe("media flat recipes", () => {
	it("decodes an entity of another schema as an absent summary with its schema slug", () => {
		expect(
			SUMMARY_RECIPE.decode({
				data: { summary: singleRows([]), requested: singleRows([{ schemaSlug: "show" }]) },
			}),
		).toMatchObject({ success: { summary: null, entitySchemaSlug: "show" } });
	});

	it("decodes schema-specific activity fields", () => {
		const activity = bindRecipe(
			flatUngroupedFixtureRecipes.activityRecipe({ reference: { kind: "self" } }),
			{ entityId: "media-1" },
		);
		expect(
			activity.decode({
				data: {
					collectionEvents: activityRows([]),
					totals: activityRows([
						{ completionCount: 0, consumedAmount: null, unknownAmountCount: 0 },
					]),
					events: activityRows([
						{
							text: null,
							rating: null,
							properties: {},
							timeSpent: null,
							isSpoiler: null,
							startedOn: null,
							consumedOn: null,
							dateUnknown: null,
							fixtureChapter: 45,
							progressPercent: 62,
							entityId: "entity-1",
							id: "media-progress",
							sessionEntityId: null,
							eventSchemaSlug: "progress",
							createdAt: "2024-02-03T10:00:00.000Z",
							occurredAt: "2024-02-03T09:00:00.000Z",
						},
					]),
				},
			}),
		).toMatchObject({
			success: { events: [{ kind: "media", fixtureChapter: 45, id: "media-progress" }] },
		});
	});

	it("merges item and collection events into one descending order", () => {
		expect(
			ACTIVITY_RECIPE.decode({
				data: {
					totals: activityRows([
						{ completionCount: 1, consumedAmount: 169, unknownAmountCount: 0 },
					]),
					collectionEvents: activityRows([
						{
							id: "collection-added",
							collectionName: "Watchlist",
							collectionId: "collection-1",
							createdAt: "2024-02-02T10:00:00.000Z",
							occurredAt: "2024-02-02T09:00:00.000Z",
							eventSchemaSlug: "add-entity-to-collection",
						},
					]),
					events: activityRows([
						{
							text: null,
							rating: null,
							properties: {},
							timeSpent: null,
							isSpoiler: null,
							startedOn: null,
							dateUnknown: null,
							progressPercent: 42,
							entityId: "entity-1",
							id: "media-progress",
							sessionEntityId: null,
							consumedOn: ["Jellyfin"],
							eventSchemaSlug: "progress",
							createdAt: "2024-02-03T10:00:00.000Z",
							occurredAt: "2024-02-03T09:00:00.000Z",
						},
					]),
				},
			}),
		).toMatchObject({
			success: {
				truncated: false,
				completionCount: 1,
				consumedAmount: 169,
				unknownAmountCount: 0,
				events: [
					{ kind: "media", progressPercent: 42, id: "media-progress", consumedOn: ["Jellyfin"] },
					{ kind: "collection", progressPercent: null, id: "collection-added" },
				],
			},
		});
	});
});
