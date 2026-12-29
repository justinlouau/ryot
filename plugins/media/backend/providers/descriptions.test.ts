import { describe, expect } from "bun:test";

import { graphqlTestResponse } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import {
	httpSuccess,
	makeProviderTestHost,
	providerCache,
	providerConfig,
	runProviderTest,
} from "../../tests/backend/provider-test-host";
import { anilistQueries } from "../lib/vendors/anilist";
import {
	anilistStaff,
	animeDetailsMedia,
	mangaDetailsMedia,
} from "../lib/vendors/anilist.test-support";
import { details as anilistAnimeDetails } from "./anime/anilist/shared";
import { details as anilistMangaDetails } from "./manga/anilist/shared";
import { translate as tmdbGroupTranslate } from "./movie-group/tmdb/shared";
import { translate as tvdbGroupTranslate } from "./movie-group/tvdb/shared";
import { translate as tmdbMovieTranslate } from "./movie/tmdb/shared";
import { translate as tvdbMovieTranslate } from "./movie/tvdb/shared";
import { details as anilistPersonDetails } from "./person/anilist/shared";
import { translate as tmdbPersonTranslate } from "./person/tmdb/shared";
import { translate as tvdbPersonTranslate } from "./person/tvdb/shared";
import { details as vndbPersonDetails } from "./person/vndb/shared";
import showTmdb from "./show/tmdb/provider.sandbox";
import { details as tmdbShowDetails, translate as tmdbShowTranslate } from "./show/tmdb/shared";
import { details as tvdbShowDetails, translate as tvdbShowTranslate } from "./show/tvdb/shared";

const makeHost = makeProviderTestHost(showTmdb.manifest, {
	...providerCache("Bearer token"),
	getPluginConfig: providerConfig("token"),
});

describe("plain provider descriptions", () => {
	for (const [provider, entitySchemaSlug] of [
		[tmdbMovieTranslate, "movie"],
		[tmdbGroupTranslate, "movie-group"],
		[tmdbPersonTranslate, "person"],
		[tmdbShowTranslate, "show"],
		[tmdbShowTranslate, "show-season"],
		[tmdbShowTranslate, "show-episode"],
	] as const) {
		it.effect(`escapes TMDB translated ${entitySchemaSlug} prose`, () =>
			Effect.gen(function* () {
				const host = makeHost((_method, url) =>
					httpSuccess(
						url.includes("/translations")
							? {
									translations: [
										{
											iso_639_1: "fr",
											iso_3166_1: "FR",
											data: {
												name: "Name",
												title: "Title",
												overview: "*literal*",
												biography: "*literal*",
											},
										},
									],
								}
							: {},
					),
				);
				const result = yield* runProviderTest(
					"translate",
					provider,
					{
						externalId: "1",
						entitySchemaSlug,
						language: "fr-FR",
						name: "Canonical record",
						properties: { seasonNumber: 1, episodeNumber: 1, parentShowExternalId: "1" },
					},
					host,
				);
				expect(result.properties?.["description"]).toBe("\\*literal\\*");
			}),
		);
	}

	for (const [provider, entitySchemaSlug] of [
		[tvdbMovieTranslate, "movie"],
		[tvdbGroupTranslate, "movie-group"],
		[tvdbPersonTranslate, "person"],
		[tvdbShowTranslate, "show"],
		[tvdbShowTranslate, "show-season"],
		[tvdbShowTranslate, "show-episode"],
	] as const) {
		it.effect(`escapes TVDB translated ${entitySchemaSlug} prose`, () =>
			Effect.gen(function* () {
				const host = makeHost((_method, url) =>
					httpSuccess({
						data: url.includes("/translations/") ? { name: "Name", overview: "*literal*" } : {},
					}),
				);
				const result = yield* runProviderTest(
					"translate",
					provider,
					{
						externalId: "1",
						entitySchemaSlug,
						language: "fr-FR",
						name: "Canonical record",
						properties: { parentShowExternalId: "1" },
					},
					host,
				);
				expect(result.properties?.["description"]).toBe("\\*literal\\*");
			}),
		);
	}

	it.effect("escapes TMDB show, season, and episode prose during population", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) => {
				const { pathname } = new URL(url);
				if (pathname === "/3/tv/1") {
					return httpSuccess({
						name: "Show",
						overview: "*Show*",
						seasons: [{ id: 2, season_number: 1 }],
						"season/1": {
							name: "Season",
							overview: "*Season*",
							episodes: [{ id: 3, name: "Episode", episode_number: 1, overview: "*Episode*" }],
						},
					});
				}
				return httpSuccess({});
			});
			const result = yield* runProviderTest("details", tmdbShowDetails, { externalId: "1" }, host);
			expect(result.properties).toMatchObject({ description: "\\*Show\\*" });
			expect(result.childEntities).toMatchObject([
				{
					properties: { description: "\\*Season\\*" },
					childEntities: [{ properties: { description: "\\*Episode\\*" } }],
				},
			]);
		}),
	);

	it.effect("escapes TVDB translated show and raw episode prose during population", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) => {
				const { pathname } = new URL(url);
				if (pathname === "/v4/series/1/extended") {
					return httpSuccess({ data: { name: "Show", seasons: [{ id: 2, number: 1 }] } });
				}
				if (pathname.includes("/translations/")) {
					return httpSuccess({ data: { name: "Show", overview: "*Show*" } });
				}
				if (pathname === "/v4/seasons/2/extended") {
					return httpSuccess({
						data: {
							id: 2,
							number: 1,
							type: { type: "official" },
							episodes: [{ id: 3, number: 1, name: "Episode", overview: "*Episode*" }],
						},
					});
				}
				return httpSuccess({ data: [] });
			});
			const result = yield* runProviderTest("details", tvdbShowDetails, { externalId: "1" }, host);
			expect(result.properties).toMatchObject({ description: "\\*Show\\*" });
			expect(result.childEntities).toMatchObject([
				{ childEntities: [{ properties: { description: "\\*Episode\\*" } }] },
			]);
		}),
	);
});

describe("rich provider descriptions", () => {
	const anilistDescription =
		'<p><strong>Story</strong></p>\n\n<span class="markdown_spoiler"><em>ending</em></span>\n\n<span class="markdown_spoiler">Secret</span>\n\n~!**raw**!~';
	for (const [label, provider, response] of [
		[
			"anilistAnimeDetails",
			anilistAnimeDetails,
			graphqlTestResponse(anilistQueries.animeDetails, {
				Media: animeDetailsMedia({ description: anilistDescription }),
			}),
		],
		[
			"anilistMangaDetails",
			anilistMangaDetails,
			graphqlTestResponse(anilistQueries.mangaDetails, {
				Media: mangaDetailsMedia({ description: anilistDescription }),
			}),
		],
		[
			"anilistPersonDetails",
			anilistPersonDetails,
			anilistStaff({ description: anilistDescription }),
		],
	] as const) {
		it.effect(`${label} requests HTML and preserves formatted spoilers`, () =>
			Effect.gen(function* () {
				const host = makeHost((_method, _url, options) => {
					expect(options?.body).toContain("description(asHtml: true)");
					return response;
				});
				const result = yield* runProviderTest("details", provider, { externalId: "1" }, host);
				expect(result.properties).toMatchObject({
					description: "**Story**\n\n:spoiler[*ending*]\n\n:spoiler[Secret]\n\n:spoiler[**raw**]",
				});
			}),
		);
	}

	it.effect("person.vndb converts biography BBCode without exposing spoilers", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				httpSuccess({
					results: [
						{ name: "Developer", description: "[b]Biography[/b] [spoiler]hidden[/spoiler]" },
					],
				}),
			);
			const result = yield* runProviderTest(
				"details",
				vndbPersonDetails,
				{ externalId: "p1" },
				host,
			);
			expect(result.properties).toMatchObject({ description: "**Biography** :spoiler[hidden]" });
		}),
	);
});
