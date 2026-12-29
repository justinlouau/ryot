import { describe, expect } from "bun:test";

import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import {
	httpSuccess,
	makeProviderTestHost,
	providerCache,
	providerConfig,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import { mediaFailureMessage } from "../../../lib/error-message";
import provider from "./provider.sandbox";

const makeHost = makeProviderTestHost(provider.manifest, {
	...providerCache(null),
	getPluginConfig: providerConfig("listen-key"),
});

describe("podcast.listennotes sandbox script", () => {
	it.effect("normalizes podcast and paged episode HTML descriptions", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) => {
				if (url.includes("/recommendations")) {
					return httpSuccess({ recommendations: [] });
				}
				if (url.includes("/genres")) {
					return httpSuccess({ genres: [] });
				}
				const secondPage = new URL(url).searchParams.get("next_episode_pub_date") === "2";
				return httpSuccess({
					title: "Podcast",
					total_episodes: 2,
					next_episode_pub_date: 2,
					description: "<p>Show <strong>summary</strong></p>",
					episodes: [
						{
							title: "Episode",
							pub_date_ms: 1577836800000,
							id: secondPage ? "e2" : "e1",
							description: secondPage
								? "*Markdown* notes"
								: '<p>HTML <em>notes</em> <a href="/more">more</a></p>',
						},
					],
				});
			});
			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "p1" },
				host,
			);
			expect(result.properties).toMatchObject({ description: "Show **summary**" });
			expect(result.childEntities).toMatchObject([
				{ properties: { description: "HTML *notes* [more](https://www.listennotes.com/more)" } },
				{ properties: { description: "*Markdown* notes" } },
			]);
		}),
	);

	it.effect("fails when the genre taxonomy is unavailable", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, requestUrl) => {
				expect(requestUrl).toContain("/genres");
				return httpSuccess({ genres: null });
			});
			const error = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "pod-1" },
				host,
			).pipe(Effect.flip);
			expect(mediaFailureMessage(error)).toContain("Listen Notes genres must be an array");
		}),
	);

	it.effect("returns a base podcast with its episodes but no recommendations", () =>
		Effect.gen(function* () {
			const requests: URL[] = [];
			const host = makeHost(
				(_method, url) => {
					requests.push(new URL(url));
					return httpSuccess({
						genre_ids: [67],
						title: "Podcast",
						total_episodes: 1,
						description: "A show.",
						episodes: [{ id: "e1", title: "Episode", pub_date_ms: 1577836800000 }],
					});
				},
				{ getCachedValue: () => Effect.succeed({ "67": "Comedy" }) },
			);
			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ level: "base", externalId: "pod-1" },
				host,
			);
			expect(result.childEntities).toMatchObject([{ name: "Episode", externalId: "e1" }]);
			expect(result.relatedEntityGroups?.map((group) => group.relationshipSchemaSlug)).toEqual([
				"podcast-to-genre",
			]);
			expect(requests.map(({ pathname }) => pathname)).toEqual(["/api/v2/podcasts/pod-1"]);
		}),
	);

	it.effect("loads the API key and sends it in the Listen Notes auth header", () =>
		Effect.gen(function* () {
			const configKeys: string[] = [];
			const host = defineSandboxTestHost(provider.manifest, {
				getCachedValue: () => Effect.succeed(null),
				setCachedValue: () => Effect.succeed(null),
				getPluginConfig: ({ required: keys = [] }) => {
					configKeys.push(...keys);
					return Effect.succeed(Object.fromEntries(keys.map((key) => [key, "listen-key"])));
				},
				httpCall: (_method, url, options) => {
					const requestUrl = new URL(url);
					expect(requestUrl.host).toBe("listen-api.listennotes.com");
					expect(requestUrl.pathname).toBe("/api/v2/search");
					expect(options?.headers).toEqual({ "X-ListenAPI-Key": "listen-key" });
					return httpSuccess({ total: 0, results: [], next_offset: null });
				},
			});
			yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 1, pageSize: 20, query: "news" },
				host,
			);
			expect(configKeys).toEqual(["listennotesApiKey"]);
		}),
	);

	it.effect("maps search hits and derives nextPage from next_offset", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				httpSuccess({
					total: 42,
					next_offset: 20,
					results: [
						{
							id: "abc",
							image: "https://img/a.jpg",
							title_original: "A Podcast",
							earliest_pub_date_ms: 1577836800000,
						},
						{ id: "", title: "No Id" },
					],
				}),
			);
			const result = yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 1, pageSize: 20, query: "news" },
				host,
			);
			expect(result.items).toEqual([
				{ metadata: [2020], externalId: "abc", title: "A Podcast", imageUrl: "https://img/a.jpg" },
			]);
			expect(result.details).toEqual({ nextPage: 2, totalItems: 42 });
		}),
	);

	it.effect("fails a known episode inventory when its first page has no cursor", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) =>
				url.endsWith("/genres")
					? httpSuccess({ genres: [] })
					: httpSuccess({
							title: "Podcast",
							total_episodes: 3,
							episodes: [{ id: "e1", title: "Episode 1", pub_date_ms: 1577836800000 }],
						}),
			);
			const error = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "pod-1" },
				host,
			).pipe(Effect.flip);
			expect(mediaFailureMessage(error)).toContain(
				"Listen Notes episode inventory is incomplete: expected 3 episodes, received 1",
			);
		}),
	);

	it.effect("fails a known episode inventory when the cursor repeats", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) => {
				if (url.endsWith("/genres")) {
					return httpSuccess({ genres: [] });
				}
				const cursor = new URL(url).searchParams.get("next_episode_pub_date");
				return httpSuccess({
					title: "Podcast",
					next_episode_pub_date: 2,
					total_episodes: cursor === "null" ? 3 : undefined,
					episodes: [
						{
							id: cursor === "null" ? "e1" : "e2",
							title: cursor === "null" ? "Episode 1" : "Episode 2",
							pub_date_ms: cursor === "null" ? 1577836800000 : 1577923200000,
						},
					],
				});
			});
			const error = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "pod-1" },
				host,
			).pipe(Effect.flip);
			expect(mediaFailureMessage(error)).toContain(
				"Listen Notes episode inventory is incomplete: cursor repeated after 2 unique episodes",
			);
		}),
	);

	it.effect("fails a known episode inventory when the next page is empty", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) => {
				if (url.endsWith("/genres")) {
					return httpSuccess({ genres: [] });
				}
				const cursor = new URL(url).searchParams.get("next_episode_pub_date");
				return httpSuccess({
					title: "Podcast",
					next_episode_pub_date: cursor === "null" ? 2 : 3,
					total_episodes: cursor === "null" ? 3 : undefined,
					episodes:
						cursor === "null" ? [{ id: "e1", title: "Episode 1", pub_date_ms: 1577836800000 }] : [],
				});
			});
			const error = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "pod-1" },
				host,
			).pipe(Effect.flip);
			expect(mediaFailureMessage(error)).toContain(
				"Listen Notes episode inventory is incomplete: expected 3 episodes, received 1",
			);
		}),
	);

	it.effect("follows valid episode cursors when the total is unknown", () =>
		Effect.gen(function* () {
			const cursors: Array<null | string> = [];
			const host = makeHost(
				(_method, url) => {
					if (url.endsWith("/recommendations")) {
						return httpSuccess({ recommendations: [] });
					}
					if (url.endsWith("/genres")) {
						return httpSuccess({ genres: [] });
					}
					const cursor = new URL(url).searchParams.get("next_episode_pub_date");
					cursors.push(cursor);
					return httpSuccess({
						title: "Podcast",
						next_episode_pub_date: cursor === "null" ? 2 : undefined,
						episodes: [
							{
								id: cursor === "null" ? "e1" : "e2",
								title: cursor === "null" ? "Episode 1" : "Episode 2",
								pub_date_ms: cursor === "null" ? 1577836800000 : 1577923200000,
							},
						],
					});
				},
				{ getCachedValue: () => Effect.succeed({}) },
			);
			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "pod-1" },
				host,
			);
			expect(cursors).toEqual(["null", "2"]);
			expect(result.childEntities?.map(({ externalId }) => externalId)).toEqual(["e1", "e2"]);
			expect(result.properties).toMatchObject({ totalEpisodes: 2 });
		}),
	);

	it.effect(
		"reads the cached genre map and remaps recommendations into a media-suggestion group",
		() =>
			Effect.gen(function* () {
				const host = makeHost(
					(_method, requestUrl) => {
						if (requestUrl.includes("/recommendations")) {
							return httpSuccess({
								recommendations: [
									{ id: "rec-1", title: "Recommended One" },
									{ id: "", title: "Dropped" },
								],
							});
						}
						expect(new URL(requestUrl).searchParams.get("next_episode_pub_date")).toBe("null");
						return httpSuccess({
							total_episodes: 1,
							title: "My Podcast",
							genre_ids: [67, 999],
							next_episode_pub_date: 1577836800000,
							episodes: [
								{
									id: "ep-1",
									title: "Episode One",
									audio_length_sec: 3600,
									pub_date_ms: 1577836800000,
								},
							],
						});
					},
					{ getCachedValue: () => Effect.succeed({ "67": "Comedy" }) },
				);
				const result = yield* runProviderTest(
					"details",
					provider.operations.details,
					{ externalId: "pod-1" },
					host,
				);
				expect(result.childEntities).toMatchObject([
					{ externalId: "ep-1", properties: { runtime: 60 }, entitySchemaSlug: "podcast-episode" },
				]);
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "authoritative",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "media-suggestion",
						entities: [
							{ externalId: "rec-1", name: "Recommended One", providerSlug: "podcast.listennotes" },
						],
					},
					{
						direction: "outgoing",
						synchronization: "authoritative",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "podcast-to-genre",
						entities: [
							{ name: "Comedy", externalId: "comedy", providerSlug: "genre.media-catalog" },
						],
					},
				]);
			}),
	);
});
