import { describe, expect } from "bun:test";

import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import {
	httpSuccess,
	makeAnimeTestHost,
	providerConfig,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import { mediaFailureMessage } from "../../../lib/error-message";
import provider from "./provider.sandbox";

const makeHost = makeAnimeTestHost(provider.manifest, {
	getPluginConfig: providerConfig("client-id"),
});

const emptyPage = () => httpSuccess({ data: [], paging: {} });

describe("anime.myanimelist sandbox script", () => {
	it.effect("loads the MAL client ID and sends it in the auth header", () =>
		Effect.gen(function* () {
			const configKeys: string[] = [];
			const host = defineSandboxTestHost(provider.manifest, {
				getUserSettings: () => Effect.succeed({ allowNsfw: false }),
				getPluginConfig: ({ required: keys = [] }) => {
					configKeys.push(...keys);
					return Effect.succeed(Object.fromEntries(keys.map((key) => [key, "client-id"])));
				},
				httpCall: (_method, _url, options) => {
					expect(options?.headers).toEqual({ "X-MAL-CLIENT-ID": "client-id" });
					return httpSuccess({ data: [], paging: {} });
				},
			});
			yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 1, pageSize: 20, query: "hero" },
				host,
			);
			expect(configKeys).toEqual(["malClientId"]);
		}),
	);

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
					num_episodes: 12,
					main_picture: null,
					start_date: "2024-01-01",
					status: "finished_airing",
					recommendations: [{ node: { id: 2, title: "Anime Pick" } }],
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
						{ externalId: "2", name: "Anime Pick", providerSlug: "anime.myanimelist" },
					],
				},
				{
					entities: [],
					direction: "outgoing",
					synchronization: "authoritative",
					coverage: { status: "complete" },
					relationshipSchemaSlug: "anime-to-genre",
				},
			]);
		}),
	);

	it.effect(
		"maps dates, suggestive content as unrestricted, status casing, and the single airing entry",
		() =>
			Effect.gen(function* () {
				const host = makeHost(() =>
					httpSuccess({
						id: 1,
						mean: 8.1,
						nsfw: "gray",
						title: "Source",
						num_episodes: 12,
						start_date: "2024-01-05",
						status: "currently_airing",
						synopsis: "Plain synopsis",
						main_picture: { large: "https://img/l.jpg", medium: "https://img/m.jpg" },
						genres: [{ name: "Action" }, { name: "sci-fi" }, { name: "Science Fiction" }],
					}),
				);
				const result = yield* runProviderTest(
					"details",
					provider.operations.details,
					{ externalId: "1" },
					host,
				);
				expect(result.properties).toEqual({
					episodes: 12,
					publishYear: 2024,
					providerRating: 81,
					sexualContent: false,
					publishDate: "2024-01-05",
					description: "Plain synopsis",
					productionStatus: "Currently Airing",
					sourceUrl: "https://myanimelist.net/anime/1/Source",
					airingSchedule: [{ episode: 1, airingAt: "2024-01-05T00:00:00.000Z" }],
				});
				expect(result.assets).toMatchObject([
					{ type: "remote", purpose: "cover", url: "https://img/l.jpg" },
					{ type: "remote", purpose: "cover", url: "https://img/m.jpg" },
				]);
				expect(result.relatedEntityGroups?.[1]).toEqual({
					direction: "outgoing",
					synchronization: "authoritative",
					coverage: { status: "complete" },
					relationshipSchemaSlug: "anime-to-genre",
					entities: [
						{ name: "Action", externalId: "action", providerSlug: "genre.media-catalog" },
						{
							name: "Science Fiction",
							externalId: "science fiction",
							providerSlug: "genre.media-catalog",
						},
					],
				});
			}),
	);
	it.effect("omits absent genres and fails malformed genre collections", () =>
		Effect.gen(function* () {
			const omittedHost = makeHost(() => httpSuccess({ id: 1, title: "Source" }));
			const malformedHost = makeHost(() =>
				httpSuccess({ id: 1, title: "Source", genres: "Action" }),
			);

			const omitted = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "1" },
				omittedHost,
			);
			const malformed = yield* Effect.flip(
				runProviderTest("details", provider.operations.details, { externalId: "1" }, malformedHost),
			);
			expect(
				omitted.relatedEntityGroups?.some(
					(group) => group.relationshipSchemaSlug === "anime-to-genre",
				),
			).toBe(false);
			expect(mediaFailureMessage(malformed)).toContain("MyAnimeList genres must be an array");
		}),
	);

	it.effect("requests the nsfw flag only when the user allows it outside app-store clients", () =>
		Effect.gen(function* () {
			const requestUrls: string[] = [];
			const collectUrl = (url: string) => {
				requestUrls.push(url);
				return emptyPage();
			};
			yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 1, pageSize: 20, query: "hero" },
				makeHost((_method, url) => collectUrl(url)),
			).pipe(
				Effect.flatMap(() =>
					runProviderTest(
						"search",
						provider.operations.search,
						{ page: 1, pageSize: 20, query: "hero" },
						makeHost((_method, url) => collectUrl(url), true),
					),
				),
				Effect.flatMap(() =>
					runProviderTest(
						"search",
						provider.operations.search,
						{ page: 1, pageSize: 20, query: "hero", restricted: true },
						makeHost((_method, url) => collectUrl(url), true),
					),
				),
			);
			expect(requestUrls[0]).not.toContain("nsfw=true");
			expect(requestUrls[1]).toContain("nsfw=true");
			expect(requestUrls[2]).not.toContain("nsfw=true");
			expect(requestUrls[0]).toContain("https://api.myanimelist.net/v2/anime?");
		}),
	);

	it.effect("derives paging from the MAL paging cursor", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				httpSuccess({
					paging: { next: "https://api.myanimelist.net/v2/anime?offset=20" },
					data: [
						{
							node: {
								id: 5,
								title: "Found",
								start_date: "2021-05-10",
								main_picture: { large: "https://img/5.jpg" },
							},
						},
					],
				}),
			);
			const result = yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 1, pageSize: 20, query: "found" },
				host,
			);
			expect(result.items).toEqual([
				{ title: "Found", externalId: "5", metadata: [2021], imageUrl: "https://img/5.jpg" },
			]);
			expect(result.details).toEqual({ nextPage: 2 });
		}),
	);

	it.effect("translates to the English or Japanese title MAL lists", () =>
		Effect.gen(function* () {
			const urls: string[] = [];
			const host = makeHost((_method, url) => {
				urls.push(url);
				return httpSuccess({
					id: 1,
					title: "Sousou no Frieren",
					alternative_titles: {
						synonyms: [],
						ja: "葬送のフリーレン",
						en: "Frieren: Beyond Journey's End",
					},
				});
			});
			const translate = (language: string) =>
				runProviderTest(
					"translate",
					provider.operations.translate,
					{ language, name: "Anime", properties: {}, externalId: "1", entitySchemaSlug: "anime" },
					host,
				);
			const results = yield* Effect.all([translate("en-US"), translate("ja"), translate("fr")]);
			expect(results).toEqual([
				{ name: "Frieren: Beyond Journey's End" },
				{ name: "葬送のフリーレン" },
				{},
			]);
			expect(urls).toEqual([
				"https://api.myanimelist.net/v2/anime/1?fields=alternative_titles",
				"https://api.myanimelist.net/v2/anime/1?fields=alternative_titles",
			]);
		}),
	);

	it.effect("keeps the main title when MAL has no English title", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				httpSuccess({
					id: 1,
					title: "Ojamajo Carnival!!",
					alternative_titles: { en: "", synonyms: [], ja: "おジャ魔女カーニバル!!" },
				}),
			);
			const result = yield* runProviderTest(
				"translate",
				provider.operations.translate,
				{
					name: "Anime",
					language: "en",
					properties: {},
					externalId: "1",
					entitySchemaSlug: "anime",
				},
				host,
			);
			expect(result).toEqual({});
		}),
	);
});
