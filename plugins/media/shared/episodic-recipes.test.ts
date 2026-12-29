import { describe, expect, it } from "bun:test";

import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import { episodicActivityData } from "../tests/client/episodic/activity-fixture";
import { episodicFixtureRecipes } from "../tests/client/episodic/recipes";

const activityRecipe = bindRecipe(
	episodicFixtureRecipes.activityRecipe({ reference: { kind: "self" } }),
	{ entityId: "parent-1" },
);

const PARENT_EVENT_ROW = {
	text: null,
	rating: null,
	properties: {},
	timeSpent: null,
	isSpoiler: null,
	startedOn: null,
	consumedOn: null,
	dateUnknown: null,
	entityId: "entity-1",
	sessionEntityId: null,
	id: "parent-complete",
	eventSchemaSlug: "complete",
	createdAt: "2024-02-02T10:00:00.000Z",
	occurredAt: "2024-02-02T09:00:00.000Z",
};

const EPISODE_EVENT_ROW = {
	text: null,
	rating: null,
	properties: {},
	timeSpent: null,
	isSpoiler: null,
	episodeNumber: 1,
	episodeRuntime: 66,
	entityId: "entity-1",
	id: "episode-review",
	sessionEntityId: null,
	progressPercent: null,
	episodeId: "episode-1",
	consumedOn: ["Jellyfin"],
	consumptionMinutes: null,
	episodeName: "The Arrest",
	eventSchemaSlug: "review",
	createdAt: "2024-02-01T10:00:00.000Z",
	occurredAt: "2024-02-01T09:00:00.000Z",
};

const EPISODE_PROGRESS_ROW = {
	consumedOn: null,
	episodeNumber: 3,
	progressPercent: 40,
	episodeRuntime: null,
	id: "episode-progress",
	episodeId: "episode-3",
	episodeName: "Behind the scenes",
	createdAt: "2024-02-03T10:00:00.000Z",
	occurredAt: "2024-02-03T09:00:00.000Z",
};

const COLLECTION_EVENT_ROW = {
	id: "collection-added",
	collectionName: "Watchlist",
	collectionId: "collection-1",
	createdAt: "2024-01-31T10:00:00.000Z",
	occurredAt: "2024-01-31T09:00:00.000Z",
	eventSchemaSlug: "add-entity-to-collection",
};

const WATCH_DAY_ROW = {
	missing: 0,
	minutes: 45,
	runtime: 31,
	episodeNumber: 1,
	episodeId: "episode-1",
	episodeName: "The Arrest",
	day: "2024-02-01T00:00:00.000Z",
	lastWatchedAt: "2024-02-01T20:00:00.000Z",
};

const decodeActivity = (input: Parameters<typeof episodicActivityData>[0]) =>
	activityRecipe.decode({
		data: episodicActivityData({ watchCount: 0, watchDays: [WATCH_DAY_ROW], ...input }),
	});

describe("episodic media recipes", () => {
	it("merges parent, episode and progress rows into one descending event order", () => {
		const sameInstant = { occurredAt: "2024-02-04T09:00:00.000Z" };

		expect(
			decodeActivity({
				episodeEvents: [EPISODE_EVENT_ROW],
				episodeProgress: [EPISODE_PROGRESS_ROW],
				parentEvents: [
					{ ...PARENT_EVENT_ROW, ...sameInstant, id: "b", createdAt: "2024-02-04T10:00:00.000Z" },
					{ ...PARENT_EVENT_ROW, ...sameInstant, id: "a", createdAt: "2024-02-04T10:00:00.000Z" },
					{ ...PARENT_EVENT_ROW, ...sameInstant, id: "c", createdAt: "2024-02-04T11:00:00.000Z" },
				],
			}),
		).toMatchObject({
			success: {
				truncated: false,
				events: [
					{ id: "c" },
					{ id: "b" },
					{ id: "a" },
					{ id: "episode-progress" },
					{ id: "episode-review" },
				],
			},
		});
	});

	it("carries season reviews with their season identity", () => {
		expect(
			decodeActivity({
				seasonEvents: [
					{
						...PARENT_EVENT_ROW,
						seasonNumber: 2,
						id: "season-review",
						seasonId: "season-2",
						seasonName: "Season 2",
					},
				],
			}),
		).toMatchObject({
			success: {
				events: [
					{
						kind: "season",
						id: "season-review",
						eventSchemaSlug: "review",
						season: { id: "season-2", seasonNumber: 2, name: "Season 2" },
					},
				],
			},
		});
	});

	it("keeps parent activity separate from episode activity without duplicating rows", () => {
		const decoded = decodeActivity({
			parentEvents: [PARENT_EVENT_ROW],
			episodeEvents: [EPISODE_EVENT_ROW],
			episodeProgress: [EPISODE_PROGRESS_ROW],
		});
		if (decoded._tag === "Failure") {
			throw new Error("Expected a decoded activity result");
		}

		expect(decoded.success.events.map((event) => event.kind)).toEqual([
			"episode",
			"parent",
			"episode",
		]);
		expect(decoded.success.events.filter((event) => event.kind === "parent")).toMatchObject([
			{ id: "parent-complete", eventSchemaSlug: "complete" },
		]);
	});

	it("decodes episode progress with the episode identity the row carries", () => {
		expect(decodeActivity({ episodeProgress: [EPISODE_PROGRESS_ROW] })).toMatchObject({
			success: {
				events: [
					{
						progressPercent: 40,
						eventSchemaSlug: "progress",
						episode: {
							runtime: null,
							id: "episode-3",
							episodeNumber: 3,
							name: "Behind the scenes",
						},
					},
				],
			},
		});
	});

	it("decodes collection membership changes into the shared descending event order", () => {
		expect(
			decodeActivity({
				parentEvents: [PARENT_EVENT_ROW],
				collectionEvents: [
					COLLECTION_EVENT_ROW,
					{
						...COLLECTION_EVENT_ROW,
						id: "collection-removed",
						createdAt: "2024-02-03T10:00:00.000Z",
						occurredAt: "2024-02-03T09:00:00.000Z",
						eventSchemaSlug: "remove-entity-from-collection",
					},
				],
			}),
		).toMatchObject({
			success: {
				events: [
					{
						kind: "collection",
						id: "collection-removed",
						eventSchemaSlug: "remove-entity-from-collection",
						collection: { name: "Watchlist", id: "collection-1" },
					},
					{ kind: "parent", id: "parent-complete" },
					{ kind: "collection", id: "collection-added" },
				],
			},
		});
	});

	it("attaches the completions reviews name to their watch day and episode", () => {
		const event = { day: WATCH_DAY_ROW.day, episodeId: "episode-1" };
		expect(
			decodeActivity({
				watchDayReviews: [
					{ ...event, id: "watch-1" },
					{ ...event, id: "watch-2" },
					{ ...event, id: "other", episodeId: "episode-2" },
				],
			}),
		).toMatchObject({ success: { watchDays: [{ eventIds: ["watch-1", "watch-2"] }] } });
	});

	it("reports truncation when watch-day sources hold more rows", () => {
		const data = episodicActivityData({ watchDays: [WATCH_DAY_ROW] });
		expect(
			activityRecipe.decode({
				data: {
					...data,
					watchDaySources: {
						...data.watchDaySources,
						pageInfo: { limit: 1000, hasMore: true, nextCursor: "source-cursor" },
					},
				},
			}),
		).toMatchObject({ success: { truncated: true, hasMoreActivities: true } });
	});

	it("reports truncation when any activity page holds more rows", () => {
		expect(
			activityRecipe.decode({
				data: {
					...episodicActivityData({ watchDays: [WATCH_DAY_ROW] }),
					episodeEvents: rowsResult([EPISODE_EVENT_ROW], {
						limit: 100,
						hasMore: true,
						nextCursor: "episode-cursor",
					}),
				},
			}),
		).toMatchObject({ success: { truncated: true } });
	});
});
