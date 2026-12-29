import { describe, expect } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import {
	httpSuccess,
	makeProviderTestHost,
	providerConfig,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";

const makeHost = makeProviderTestHost(provider.manifest, {
	getPluginConfig: providerConfig("client-id"),
	getUserSettings: () => Effect.succeed({ allowNsfw: false }),
});
describe("manga.myanimelist sandbox script", () => {
	it.effect("keeps MAL recommendations as related entities", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				httpSuccess({
					id: 1,
					mean: 8.1,
					genres: [],
					nsfw: "white",
					synopsis: null,
					title: "Source",
					num_volumes: 10,
					num_chapters: 90,
					main_picture: null,
					status: "finished",
					start_date: "2024-01-01",
					recommendations: [{ node: { id: 2, title: "Manga Pick" } }],
					related_anime: [{ node: { id: 3, title: "Related Anime" } }],
					related_manga: [{ node: { id: 4, title: "Related Manga" } }],
				}),
			);
			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "1" },
				host,
			);
			expect(result.relatedEntityGroups).toEqual([
				{
					direction: "outgoing",
					synchronization: "authoritative",
					coverage: { status: "complete" },
					relationshipSchemaSlug: "media-suggestion",
					entities: [
						{ externalId: "3", name: "Related Anime", providerSlug: "anime.myanimelist" },
						{ externalId: "4", name: "Related Manga", providerSlug: "manga.myanimelist" },
						{ externalId: "2", name: "Manga Pick", providerSlug: "manga.myanimelist" },
					],
				},
				{
					entities: [],
					direction: "outgoing",
					synchronization: "authoritative",
					coverage: { status: "complete" },
					relationshipSchemaSlug: "manga-to-genre",
				},
			]);
			expect(result.properties).toMatchObject({
				volumes: 10,
				chapters: 90,
				providerRating: 81,
				sexualContent: false,
				productionStatus: "Finished",
				sourceUrl: "https://myanimelist.net/manga/1/Source",
			});
		}),
	);
});
