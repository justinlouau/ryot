import { describe, expect, it } from "bun:test";

import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import { podcastEpisodesRecipe, podcastRecipes } from "./podcast-recipes";

const rows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 1, hasMore: false, nextCursor: null });

const PODCAST_EPISODE_ROW = {
	runtime: 52,
	position: null,
	airingAt: null,
	id: "episode-9",
	episodeNumber: 9,
	restriction: null,
	state: "untracked",
	progressPercent: null,
	name: "The Interview",
	airingSourceUrl: null,
	publishDate: "2025-03-13",
	schemaSlug: "podcast-episode",
	description: "A long conversation.",
	assetStatus: { state: "idle", availability: "none" },
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	image: { type: "remote", url: "https://images.test/episode-9.jpg" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
};

describe("media podcast query recipes", () => {
	it("decodes an episode page with its next cursor", () => {
		const recipe = bindRecipe(podcastEpisodesRecipe({ reference: { kind: "self" } }), {
			limit: 40,
			after: "cursor-1",
			containerId: "podcast-1",
		});
		expect(
			recipe.decode({
				data: {
					episodes: rowsResult([PODCAST_EPISODE_ROW], {
						limit: 40,
						hasMore: true,
						nextCursor: "cursor-2",
					}),
				},
			}),
		).toMatchObject({
			success: {
				pageInfo: { nextCursor: "cursor-2" },
				items: [{ id: "episode-9", state: "untracked" }],
			},
		});
	});

	it("decodes unlinked creators in the podcast overview", () => {
		const recipe = bindRecipe(podcastRecipes.overviewRecipe({ reference: { kind: "self" } }), {
			entityId: "podcast-1",
		});

		expect(
			recipe.decode({
				data: {
					people: rows([]),
					companies: rows([]),
					recommendations: rows([]),
					creators: rows([{ unlinkedCreators: [{ name: "Acme Media", roleCode: "publisher" }] }]),
				},
			}),
		).toMatchObject({
			success: { creators: { unlinkedCreators: [{ name: "Acme Media", roleCode: "publisher" }] } },
		});
	});
});
