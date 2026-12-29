import { describe, expect, it } from "bun:test";

import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import { episodicActivityData } from "../tests/client/episodic/activity-fixture";
import { artworkSummaryFixture } from "../tests/client/summary-fixture";
import { mediaGalleryRecipe } from "./artwork-recipes";
import { showRecipes, showSeasonsRecipe } from "./show-recipes";

const TMDB_NAME = { namespace: "media-owner", key: "provider.tmdb.name" };

const showRows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 1, hasMore: false, nextCursor: null });
const ACTIVITY_RECIPE = bindRecipe(showRecipes.activityRecipe({ reference: { kind: "self" } }), {
	entityId: "show-1",
});

const EPISODE_PROGRESS_ROW = {
	seasonNumber: 0,
	consumedOn: null,
	episodeNumber: 3,
	progressPercent: 40,
	episodeRuntime: null,
	id: "special-progress",
	episodeId: "special-3",
	episodeName: "Behind the scenes",
	createdAt: "2024-02-03T10:00:00.000Z",
	occurredAt: "2024-02-03T09:00:00.000Z",
};

const SEASON_ROW = {
	id: "season-1",
	seasonNumber: 1,
	episodeTotal: 4,
	watchedTotal: 1,
	upcomingTotal: 0,
};

const SHOW_SUMMARY_ROW = {
	owned: false,
	id: "show-1",
	userRating: null,
	ownedEpisodes: 0,

	totalSeasons: 1,
	isCustom: false,
	totalEpisodes: 4,
	airedEpisodes: 4,
	isMonitored: true,
	publishYear: 2025,
	state: "complete",
	restriction: null,
	watchedEpisodes: 1,
	schemaSlug: "show",
	upcomingEpisodes: 0,
	name: "Adolescence",
	inProgressEpisodes: 0,
	providerRating: 78.25,
	originalLanguage: "en",
	isInMediaLibrary: true,
	providerName: TMDB_NAME,
	providerCheckedAt: null,
	productionStatus: "Ended",
	publishDate: "2025-03-13",
	description: "A synopsis.",
	translationStatus: { state: "idle", availability: "none" },
	nextUp: { items: [], pageInfo: { limit: 1, hasMore: false } },
	populationStatus: { state: "succeeded", availability: "complete" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
	collections: {
		pageInfo: { limit: 6, hasMore: false },
		items: [{ name: "Completed", id: "collection-1" }],
	},
	genres: {
		pageInfo: { limit: 100, hasMore: false },
		items: [
			{ name: "Crime", id: "genre-crime" },
			{ name: "Drama", id: "genre-drama" },
		],
	},
	...artworkSummaryFixture([
		{ type: "remote", purpose: "backdrop", url: "https://images.test/backdrop.jpg" },
		{ type: "remote", purpose: "cover", url: "https://images.test/cover.jpg" },
	]),
	trailers: null,
	watchProviders: [
		{
			link: null,
			country: "GB",
			providers: [{ image: null, name: "Netflix", offers: ["stream"] }],
		},
		{
			country: "US",
			link: "https://www.themoviedb.org/tv/1/watch?locale=US",
			providers: [
				{ name: "Netflix", offers: ["stream"], image: "https://images.test/netflix.jpg" },
				{ image: null, name: "Apple TV", offers: ["rent", "buy"] },
			],
		},
	],
};
describe("media show query recipes", () => {
	it("decodes a show's stored episode orders and treats a show without any as having none", () => {
		const recipe = bindRecipe(showSeasonsRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});
		const episodeOrders = [
			{
				type: "dvd",
				name: "DVD Order",
				description: null,
				externalId: "dvd-order",
				groups: [{ order: 1, name: "Disc 1", episodeExternalIds: ["1048593", "1048594"] }],
			},
		];
		const decode = (orders: unknown) =>
			recipe.decode({
				data: {
					seasons: rowsResult([], { limit: 4, hasMore: false, nextCursor: null }),
					show: showRows([
						{
							id: "show-1",
							seasonTotal: 0,
							name: "Firefly",
							restriction: null,
							schemaSlug: "show",
							episodeOrders: orders,
							lastSeasonNumber: null,
							translationStatus: { state: "idle", availability: "none" },
							populationStatus: { state: "succeeded", availability: "complete" },
							relatedPopulationStatus: { state: "succeeded", availability: "complete" },
						},
					]),
				},
			});

		expect(decode(episodeOrders)).toMatchObject({ success: { episodeOrders } });
		expect(decode(null)).toMatchObject({ success: { episodeOrders: [] } });
		expect(decode([{ ...episodeOrders[0], type: "broadcast" }])._tag).toBe("Failure");
	});

	it("decodes the summary's next up as the one episode its include returned", () => {
		const recipe = bindRecipe(showRecipes.summaryRecipe({ reference: { kind: "self" } }), {
			entityId: "show-1",
		});
		const nextUp = {
			runtime: 58,
			image: null,
			position: null,
			airingAt: null,
			id: "episode-5",
			seasonNumber: 2,
			episodeNumber: 5,
			description: null,
			restriction: null,
			state: "untracked",
			name: "The Return",
			progressPercent: null,
			airingSourceUrl: null,
			publishDate: "2025-04-01",
			schemaSlug: "show-episode",
			assetStatus: { state: "idle", availability: "none" },
			translationStatus: { state: "idle", availability: "none" },
			populationStatus: { state: "succeeded", availability: "complete" },
			relatedPopulationStatus: { state: "succeeded", availability: "complete" },
		};

		expect(
			recipe.decode({
				data: {
					requested: showRows([{ schemaSlug: "show" }]),
					summary: showRows([
						{
							...SHOW_SUMMARY_ROW,
							nextUp: { items: [nextUp], pageInfo: { limit: 1, hasMore: false } },
						},
					]),
				},
			}),
		).toMatchObject({ success: { summary: { nextUp } } });
	});

	it("reads provider artwork with a filter and retains authored images", () => {
		const recipe = bindRecipe(mediaGalleryRecipe({ reference: { kind: "self" } }), {
			purpose: "logo",
			entityId: "show-1",
		});
		const logo = { type: "remote", purpose: "logo", url: "https://images.test/logo.svg" };
		const cover = { type: "local", purpose: "cover", key: "user-cover" };
		const counts = [{ count: 1, purpose: "logo" }];
		const assetStatus = { state: "running", availability: "partial" };
		expect(
			recipe.decode({
				data: {
					images: showRows([{ image: logo }]),
					counts: { ...showRows(counts), type: "aggregate" },
					subject: showRows([{ assetStatus, images: [cover] }]),
				},
			}),
		).toMatchObject({
			success: { counts, assetStatus, authored: [cover], items: [{ image: logo }] },
		});
	});

	it("decodes special-episode progress with its season and episode identity", () => {
		expect(
			ACTIVITY_RECIPE.decode({
				data: episodicActivityData({
					coverage: [SEASON_ROW],
					episodeProgress: [EPISODE_PROGRESS_ROW],
				}),
			}),
		).toMatchObject({
			success: {
				events: [
					{
						progressPercent: 40,
						eventSchemaSlug: "progress",
						episode: {
							runtime: null,
							id: "special-3",
							seasonNumber: 0,
							episodeNumber: 3,
							name: "Behind the scenes",
						},
					},
				],
			},
		});
	});
});
