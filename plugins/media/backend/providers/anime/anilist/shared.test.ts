import { describe, expect } from "bun:test";

import { graphqlTestRequest, graphqlTestResponse } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import { makeAnimeTestHost, runProviderTest } from "../../../../tests/backend/provider-test-host";
import { anilistQueries } from "../../../lib/vendors/anilist";
import { anilistTitle, animeDetailsMedia } from "../../../lib/vendors/anilist.test-support";
import provider from "./provider.sandbox";

const makeHost = makeAnimeTestHost(provider.manifest);
const searchResponse = () =>
	graphqlTestResponse(anilistQueries.mediaSearch, { Page: { media: [], pageInfo: { total: 41 } } });

describe("anime.anilist sandbox script", () => {
	it.effect("fetches all three airing schedule pages and keeps the unpaged studios inventory", () =>
		Effect.gen(function* () {
			const bodies: string[] = [];
			const host = makeHost((_method, _url, options) => {
				bodies.push(options?.body ?? "");
				const page = bodies.length;
				const airingSchedule = {
					pageInfo: { hasNextPage: page < 3 },
					nodes: [
						{ episode: page, airingAt: 1700000000 + page * 60 },
						{ episode: page, airingAt: 1700000000 + page * 60 },
					],
				};
				return page === 1
					? graphqlTestResponse(anilistQueries.animeDetails, {
							Media: animeDetailsMedia({
								airingSchedule,
								studios: { nodes: [{ id: 5, name: "Studio" }] },
							}),
						})
					: graphqlTestResponse(anilistQueries.airingSchedule, { Media: { airingSchedule } });
			});
			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "1" },
				host,
			);
			expect(bodies).toHaveLength(3);
			expect(bodies[0]).toContain("recommendations(page: 1, perPage: 25, sort: RATING_DESC)");
			expect(graphqlTestRequest({ body: bodies[1] })?.variables).toEqual({ id: 1, page: 2 });
			expect(graphqlTestRequest({ body: bodies[2] })?.variables).toEqual({ id: 1, page: 3 });
			expect(result.properties).toMatchObject({
				airingSchedule: [
					{ episode: 1, airingAt: "2023-11-14T22:14:20.000Z" },
					{ episode: 2, airingAt: "2023-11-14T22:15:20.000Z" },
					{ episode: 3, airingAt: "2023-11-14T22:16:20.000Z" },
				],
			});
			expect(result.relatedEntityGroups?.[0]).toMatchObject({
				synchronization: "authoritative",
				coverage: { status: "complete" },
			});
		}),
	);

	it.effect(
		"preserves description formatting, title-cases status, and orders the airing schedule",
		() =>
			Effect.gen(function* () {
				const host = makeHost(() =>
					graphqlTestResponse(anilistQueries.animeDetails, {
						Media: animeDetailsMedia({
							episodes: 24,
							isAdult: true,
							averageScore: 84,
							recommendations: null,
							status: "NOT_YET_RELEASED",
							bannerImage: "https://img/banner.jpg",
							trailer: { site: "youtube", id: "anilistVid1" },
							startDate: { day: null, year: 2020, month: null },
							coverImage: { extraLarge: "https://img/cover.jpg" },
							nextAiringEpisode: { episode: 3, airingAt: 1700001200 },
							genres: ["Action", "Action", "sci-fi", "Science Fiction", null],
							description: 'Line one<br>Line <span class="markdown_spoiler"><i>two</i></span>',
							studios: {
								nodes: [
									{ id: 5, name: "Studio A" },
									{ id: 5, name: "Duplicate" },
								],
							},
							airingSchedule: {
								pageInfo: { hasNextPage: false },
								nodes: [
									{ episode: 2, airingAt: 1700000600 },
									{ episode: 1, airingAt: 1700000000 },
								],
							},
						}),
					}),
				);
				const result = yield* runProviderTest(
					"details",
					provider.operations.details,
					{ externalId: "1" },
					host,
				);
				expect(result.relatedEntityGroups?.[0]?.entities).toEqual([
					{
						externalId: "5",
						name: "Studio A",
						providerSlug: "company.anilist",
						relationshipProperties: { roles: [], roleCodes: ["studio"] },
					},
				]);
				expect(result.properties).toEqual({
					episodes: 24,
					publishYear: 2020,
					providerRating: 84,
					sexualContent: true,
					productionStatus: "Not Yet Released",
					sourceUrl: "https://anilist.co/anime/1/Source",
					description: "Line one\\\nLine :spoiler[*two*]",
					trailers: [{ name: null, youtubeId: "anilistVid1" }],

					airingSchedule: [
						{ episode: 1, airingAt: "2023-11-14T22:13:20.000Z" },
						{ episode: 2, airingAt: "2023-11-14T22:23:20.000Z" },
						{ episode: 3, airingAt: "2023-11-14T22:33:20.000Z" },
					],
				});
				expect(result.assets).toMatchObject([
					{ type: "remote", purpose: "cover", url: "https://img/cover.jpg" },
					{ type: "remote", purpose: "backdrop", url: "https://img/banner.jpg" },
				]);
				expect(result.relatedEntityGroups?.[2]).toEqual({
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
	it.effect("requests non-adult media only until the user allows NSFW", () =>
		Effect.gen(function* () {
			const requestBodies: string[] = [];
			const collectBody = (options: undefined | { body?: string | undefined }) => {
				requestBodies.push(options?.body ?? "");
				return searchResponse();
			};
			const secondPage = yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 2, pageSize: 20, query: "hero" },
				makeHost((_method, url, options) => {
					expect(new URL(url).host).toBe("graphql.anilist.co");
					return collectBody(options);
				}),
			);
			expect(secondPage.details).toEqual({ nextPage: 3, totalItems: 41 });
			const result = yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 3, pageSize: 20, query: "hero" },
				makeHost((_method, url, options) => {
					expect(new URL(url).host).toBe("graphql.anilist.co");
					return collectBody(options);
				}, true),
			);

			expect(result.details).toEqual({ totalItems: 41, nextPage: null });
			const [defaultBody, nsfwBody] = requestBodies.map((body): unknown => JSON.parse(body));
			expect(defaultBody).toMatchObject({
				variables: { page: 2, perPage: 20, type: "ANIME", search: "hero", isAdult: false },
			});
			expect(nsfwBody).toHaveProperty("variables", {
				page: 3,
				perPage: 20,
				type: "ANIME",
				search: "hero",
			});
		}),
	);
	it.effect("maps search items and drops entries without a usable title", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				graphqlTestResponse(anilistQueries.mediaSearch, {
					Page: {
						pageInfo: { total: 3 },
						media: [
							{
								id: 7,
								bannerImage: null,
								coverImage: { extraLarge: "https://img/7.jpg" },
								startDate: { day: null, year: 2001, month: null },
								title: anilistTitle(null, { romaji: "Romaji Pick" }),
							},
							{
								id: 9,
								startDate: null,
								coverImage: null,
								bannerImage: null,
								title: anilistTitle(" "),
							},
							null,
						],
					},
				}),
			);
			const result = yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 1, pageSize: 20, query: "pick" },
				host,
			);
			expect(result.items).toEqual([
				{ externalId: "7", metadata: [2001], title: "Romaji Pick", imageUrl: "https://img/7.jpg" },
			]);
		}),
	);
	it.effect("translates only supported languages using the requested title", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				graphqlTestResponse(anilistQueries.mediaTranslation, {
					Media: {
						id: 1,
						type: "ANIME",
						title: anilistTitle("English", { romaji: "Romaji", native: "Native" }),
					},
				}),
			);
			const romaji = yield* runProviderTest(
				"translate",
				provider.operations.translate,
				{
					name: "Anime",
					properties: {},
					externalId: "1",
					language: "ja-latn",
					entitySchemaSlug: "anime",
				},
				host,
			);
			expect(romaji).toEqual({ name: "Romaji" });
			const result = yield* runProviderTest(
				"translate",
				provider.operations.translate,
				{
					name: "Anime",
					language: "fr",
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
