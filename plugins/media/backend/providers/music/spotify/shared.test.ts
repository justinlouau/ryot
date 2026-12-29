import { describe, expect } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import {
	httpSuccess,
	makeSpotifyTestHost,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";

const makeHost = makeSpotifyTestHost(provider.manifest);
describe("music.spotify sandbox script", () => {
	it.effect(
		"maps track search hits, drops entries without an id, and reuses the cached token",
		() =>
			Effect.gen(function* () {
				let tokenPosts = 0;
				const searchBody = {
					tracks: {
						total: 2,
						items: [
							{
								id: "t1",
								name: "Track One",
								album: {
									release_date: "2020-05-01",
									images: [
										{ width: 64, height: 64, url: "https://img/small.jpg" },
										{ width: 640, height: 640, url: "https://img/big.jpg" },
									],
								},
							},
							{ name: "No Id" },
						],
					},
				};
				const host = makeHost([], {
					httpCall: (_method, url) => {
						if (new URL(url).hostname === "accounts.spotify.com") {
							tokenPosts += 1;
							return httpSuccess({ access_token: "unexpected" });
						}
						return url.includes("/search")
							? httpSuccess(searchBody)
							: Effect.fail({ message: `no route: ${url}` });
					},
				});
				const result = yield* runProviderTest(
					"search",
					provider.operations.search,
					{ page: 1, pageSize: 20, query: "track" },
					host,
				);
				expect(tokenPosts).toBe(0);
				expect(result.items).toEqual([
					{
						metadata: [2020],
						externalId: "t1",
						title: "Track One",
						imageUrl: "https://img/big.jpg",
					},
				]);
				expect(result.details).toEqual({ totalItems: 2, nextPage: null });
			}),
	);

	it.effect("keeps complete artist credits and a single additive album membership", () =>
		Effect.gen(function* () {
			const host = makeHost([
				{
					match: (url) => url.includes("/tracks/"),
					body: {
						id: "t1",
						name: "The Track",
						duration_ms: 215000,
						album: { id: "al1", name: "The Album" },
						artists: [
							{ id: "a1", name: "First Artist" },
							{ id: "a2", name: "Second Artist" },
						],
					},
				},
			]);
			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "t1" },
				host,
			);

			const artists = result.relatedEntityGroups?.find(
				({ relationshipSchemaSlug }) => relationshipSchemaSlug === "person-to-music",
			);
			expect(artists).toMatchObject({
				direction: "incoming",
				synchronization: "authoritative",
				coverage: { status: "complete" },
			});
			expect(artists?.entities.map(({ externalId }) => externalId)).toEqual(["a1", "a2"]);
			const album = result.relatedEntityGroups?.find(
				({ relationshipSchemaSlug }) => relationshipSchemaSlug === "music-group-to-music",
			);
			expect(album).toMatchObject({
				direction: "incoming",
				synchronization: "additive",
				coverage: { status: "source-limited" },
			});
			expect(album?.entities.map(({ externalId }) => externalId)).toEqual(["al1"]);
			expect(result.properties).toMatchObject({ duration: 215 });
		}),
	);

	it.effect("requests a fresh token on a cache miss and caches it with the computed ttl", () =>
		Effect.gen(function* () {
			const cacheWrites: Array<readonly [string, unknown, number]> = [];
			const host = makeHost([{ body: { tracks: {} }, match: (url) => url.includes("/search") }], {
				getCachedValue: () => Effect.succeed(null),
				setCachedValue: (key, value, ttl) => {
					cacheWrites.push([key, value, ttl]);
					return Effect.succeed(null);
				},
				httpCall: (_method, url) => {
					const requestUrl = new URL(url);
					if (requestUrl.host === "accounts.spotify.com") {
						expect(requestUrl.pathname).toBe("/api/token");
						return httpSuccess({ expires_in: 3600, access_token: "fresh-token" });
					}
					expect(requestUrl.host).toBe("api.spotify.com");
					expect(requestUrl.pathname).toBe("/v1/search");
					return httpSuccess({ tracks: { total: 0, items: [] } });
				},
			});
			const result = yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 1, pageSize: 20, query: "track" },
				host,
			);
			expect(cacheWrites).toEqual([["spotify_access_token", "fresh-token", 3300]]);
			expect(result.items).toEqual([]);
		}),
	);
});
