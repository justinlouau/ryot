import { describe, expect, it } from "bun:test";

import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";
import { savedViewDataSourceAccess, validateRyotQLDocument } from "@ryot-io/ryotql/validator";

import { mediaActivityLogContextRecipe } from "./activity-log-recipes";

const recipe = bindRecipe(mediaActivityLogContextRecipe({ reference: { kind: "self" } }), {
	entityId: "entity-1",
});

const rows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 100, hasMore: false, nextCursor: null });

const includeRows = (items: readonly Record<string, unknown>[]) => ({
	items,
	pageInfo: { limit: 100, hasMore: false },
});

const aggregateRows = (values: readonly string[]) => ({
	type: "aggregate" as const,
	pageInfo: { limit: 10, hasMore: false, nextCursor: null },
	items: values.map((value) => ({ value, lastUsedAt: "2026-03-01T00:00:00.000Z" })),
});

const targetRow = (overrides: Record<string, unknown> = {}) => ({
	pages: null,
	runtime: null,
	volumes: null,
	id: "entity-1",
	name: "Entity",
	chapters: null,
	episodes: null,
	position: null,
	timeSpent: null,
	restriction: null,
	state: "untracked",
	schemaSlug: "movie",
	positionTotal: null,
	progressPercent: null,
	latestActivityAt: null,
	platformReleases: null,
	seasons: includeRows([]),
	showNextUp: includeRows([]),
	podcastNextUp: includeRows([]),
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
	...overrides,
});

const unplayed = { runtime: 58, position: null, progressPercent: null };

const decodeContext = (
	target: undefined | Record<string, unknown>,
	entityConsumedOn: readonly string[] = [],
	recentConsumedOn: readonly string[] = [],
	platforms: readonly string[] = [],
) =>
	recipe.decode({
		data: {
			recentPlatforms: aggregateRows([]),
			entityPlatforms: aggregateRows(platforms),
			entityConsumedOn: aggregateRows(entityConsumedOn),
			recentConsumedOn: aggregateRows(recentConsumedOn),
			target: rows(target === undefined ? [] : [target]),
		},
	});

describe("media activity log context recipe", () => {
	it("validates the document", () => {
		expect(validateRyotQLDocument(recipe.document, savedViewDataSourceAccess).error).toBeNull();
	});

	it("lists this entity's sources before recent ones without repeats", () => {
		const context = Result.getOrThrow(
			decodeContext(targetRow(), ["Netflix", "Plex"], ["Plex", "Hulu", "Netflix"]),
		);
		expect(context?.consumedOn).toEqual(["Netflix", "Plex", "Hulu"]);
	});

	it("lists released platforms once and recorded platforms apart from them", () => {
		const context = Result.getOrThrow(
			decodeContext(
				targetRow({
					schemaSlug: "video-game",
					platformReleases: [{ name: "PC" }, { name: "PC", releaseRegion: "Europe" }],
				}),
				[],
				[],
				["Steam Deck"],
			),
		);
		expect(context?.releasePlatforms).toEqual(["PC"]);
		expect(context?.platforms).toEqual(["Steam Deck"]);
	});

	it("returns position, percent and the show's next-up episode with its seasons", () => {
		const nextUp = {
			...unplayed,
			name: "Four",
			id: "episode-4",
			seasonNumber: 2,
			episodeNumber: 4,
		};
		const context = Result.getOrThrow(
			decodeContext(
				targetRow({
					schemaSlug: "show",
					state: "in_progress",
					progressPercent: 58.33,
					showNextUp: includeRows([nextUp]),
					position: { position: 7, unit: "episodes" },
					seasons: includeRows([{ id: "season-1", seasonNumber: 1, name: "Season 1" }]),
				}),
			),
		);
		expect(context).toMatchObject({
			nextUp,
			progressPercent: 58.33,
			position: { position: 7, unit: "episodes" },
			seasons: [{ id: "season-1", seasonNumber: 1, name: "Season 1" }],
		});
	});

	it("falls back to the podcast next-up episode", () => {
		const nextUp = {
			...unplayed,
			name: "Nine",
			id: "episode-9",
			episodeNumber: 9,
			seasonNumber: null,
		};
		const context = Result.getOrThrow(
			decodeContext(targetRow({ schemaSlug: "podcast", podcastNextUp: includeRows([nextUp]) })),
		);
		expect(context?.nextUp).toEqual<unknown>(nextUp);
	});
});
