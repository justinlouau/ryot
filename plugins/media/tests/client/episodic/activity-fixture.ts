import { Result } from "@ryot-io/plugin-kit/effect";
import type { ProjectionProcessing } from "@ryot-io/plugin-kit/ryotql";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { headlineTotals, rowsResult, watchDayResults } from "../query-result-fixture";
import { episodicFixtureRecipes } from "./recipes";

const episodicActivityFixtureRecipe = bindRecipe(
	episodicFixtureRecipes.activityRecipe({ reference: { kind: "self" } }),
	{ entityId: "parent-1" },
);
const emptyEventProperties = {
	text: null,
	rating: null,
	properties: {},
	timeSpent: null,
	isSpoiler: null,
	consumedOn: null,
	entityId: "entity-1",
	sessionEntityId: null,
	consumptionMinutes: null,
};

const emptyParentProperties = { ...emptyEventProperties, startedOn: null, dateUnknown: null };

const episodicCoverageRow = { id: "parent-1", episodeTotal: 4, watchedTotal: 2, upcomingTotal: 0 };

const episodicBacklogEventRow = {
	...emptyParentProperties,
	id: "parent-backlog",
	eventSchemaSlug: "backlog",
	createdAt: "2025-11-01T12:00:05.000Z",
	occurredAt: "2025-11-01T12:00:00.000Z",
};

const episodicLibraryEventRow = {
	...emptyParentProperties,
	id: "parent-library",
	createdAt: "2025-11-01T00:00:05.000Z",
	occurredAt: "2025-11-01T00:00:00.000Z",
	eventSchemaSlug: "add-to-media-library",
};

const episodicCompletionEventRow = {
	...emptyParentProperties,
	timeSpent: 240,
	id: "parent-complete",
	eventSchemaSlug: "complete",
	createdAt: "2025-11-06T12:00:05.000Z",
	occurredAt: "2025-11-06T12:00:00.000Z",
};

const episodicReviewEventRow = {
	...emptyParentProperties,
	rating: 82,
	properties: {},
	isSpoiler: false,
	id: "parent-review",
	entityId: "entity-1",
	sessionEntityId: null,
	eventSchemaSlug: "review",
	text: "A devastating listen.",
	createdAt: "2025-11-07T12:00:05.000Z",
	occurredAt: "2025-11-07T12:00:00.000Z",
};

const episodicEpisodeReviewEventRow = {
	...emptyEventProperties,
	rating: 90,
	properties: {},
	isSpoiler: true,
	episodeNumber: 1,
	episodeRuntime: 55,
	entityId: "entity-1",
	sessionEntityId: null,
	progressPercent: null,
	episodeId: "episode-1",
	id: "episode-1-review",
	eventSchemaSlug: "review",
	episodeName: "Episode 1: The Arrest",
	createdAt: "2025-11-05T10:00:05.000Z",
	occurredAt: "2025-11-05T10:00:00.000Z",
	text: "The arrest scene is the whole thing.",
};

const episodicProgressRow = {
	episodeNumber: 3,
	progressPercent: 40,
	consumedOn: ["Plex"],
	episodeRuntime: null,
	episodeId: "episode-3",
	id: "episode-3-progress",
	episodeName: "Behind the scenes",
	createdAt: "2025-11-08T12:00:05.000Z",
	occurredAt: "2025-11-08T12:00:00.000Z",
};

const episodicCollectionAddedEventRow = {
	id: "watchlist-added",
	collectionName: "Watchlist",
	collectionId: "collection-1",
	createdAt: "2025-11-02T09:00:05.000Z",
	occurredAt: "2025-11-02T09:00:00.000Z",
	eventSchemaSlug: "add-entity-to-collection",
};

export const episodicFirstWatchDayRow = {
	missing: 0,
	minutes: 66,
	runtime: 55,
	episodeNumber: 1,
	day: "2025-11-04",
	episodeId: "episode-1",
	consumedOn: ["Jellyfin"],
	episodeName: "Episode 1: The Arrest",
	lastWatchedAt: "2025-11-04T21:00:00.000Z",
};

const episodicSecondWatchDayRow = {
	missing: 1,
	runtime: 61,
	minutes: null,
	episodeNumber: 2,
	day: "2025-11-05",
	episodeId: "episode-2",
	consumedOn: ["Jellyfin"],
	episodeName: "Episode 2: The Interview",
	lastWatchedAt: "2025-11-05T21:00:00.000Z",
};

export const episodicSameDayWatchRow = {
	...episodicSecondWatchDayRow,
	day: episodicFirstWatchDayRow.day,
	lastWatchedAt: "2025-11-04T22:00:00.000Z",
};

const episodicRewatchWatchDayRow = {
	...episodicFirstWatchDayRow,
	minutes: null,
	day: "2026-03-01",
	consumedOn: ["Netflix"],
	lastWatchedAt: "2026-03-01T21:00:00.000Z",
};

const episodicRewatchCompletionEventRow = {
	...emptyParentProperties,
	eventSchemaSlug: "complete",
	id: "parent-complete-rewatch",
	createdAt: "2026-03-02T12:00:05.000Z",
	occurredAt: "2026-03-02T12:00:00.000Z",
};

type ActivityRows = {
	readonly truncated?: boolean;
	readonly watchCount?: number;
	readonly consumedAmount?: number;
	readonly unknownAmountCount?: number;
	readonly consumptionProcessing?: ProjectionProcessing;
	readonly coverage?: readonly Record<string, unknown>[];
	readonly watchDays?: readonly Record<string, unknown>[];
	readonly seasonEvents?: readonly Record<string, unknown>[];
	readonly parentEvents?: readonly Record<string, unknown>[];
	readonly episodeEvents?: readonly Record<string, unknown>[];
	readonly watchDayReviews?: readonly Record<string, unknown>[];
	readonly episodeProgress?: readonly Record<string, unknown>[];
	readonly collectionEvents?: readonly Record<string, unknown>[];
};

const activityRows = (items: readonly Record<string, unknown>[], hasMore: boolean) =>
	rowsResult(items, { hasMore, limit: 100, nextCursor: hasMore ? "activity-cursor" : null });

const progressRows = (items: readonly Record<string, unknown>[]) =>
	activityRows(
		items.map(({ id, createdAt, occurredAt, consumedOn, progressPercent, ...episode }) => ({
			...episode,
			milestone: {
				pageInfo: { limit: 1, hasMore: false },
				items: [
					{
						id,
						createdAt,
						occurredAt,
						consumedOn,
						properties: {},
						progressPercent,
						sessionEntityId: null,
						consumptionMinutes: null,
						entityId: "episode-entity",
					},
				],
			},
		})),
		false,
	);

export const episodicActivityData = (input: ActivityRows) => {
	const hasMore = input.truncated === true;
	const coverage = input.coverage ?? [episodicCoverageRow];
	return {
		coverage: activityRows(coverage, false),
		episodeProgress: progressRows(input.episodeProgress ?? []),
		seasonEvents: activityRows(input.seasonEvents ?? [], false),
		episodeEvents: activityRows(input.episodeEvents ?? [], false),
		watchDayReviews: activityRows(input.watchDayReviews ?? [], false),
		collectionEvents: activityRows(input.collectionEvents ?? [], false),
		...watchDayResults(input.watchDays ?? [], hasMore),
		parentEvents: activityRows(input.parentEvents ?? [], hasMore),
		totals: activityRows(
			[
				{
					historyEventCount: 0,
					completionCount: input.watchCount ?? 1,
					...headlineTotals(coverage),
					consumedAmount: input.consumedAmount ?? 116,
					unknownAmountCount: input.unknownAmountCount ?? 0,
					consumptionProcessing: input.consumptionProcessing ?? "ready",
				},
			],
			false,
		),
	};
};

export const decodeEpisodicActivity = (input: ActivityRows = {}) =>
	Result.getOrThrow(
		episodicActivityFixtureRecipe.decode({
			data: episodicActivityData({
				episodeProgress: [episodicProgressRow],
				episodeEvents: [episodicEpisodeReviewEventRow],
				collectionEvents: [episodicCollectionAddedEventRow],
				watchDays: [episodicFirstWatchDayRow, episodicSecondWatchDayRow],
				parentEvents: [
					episodicLibraryEventRow,
					episodicBacklogEventRow,
					episodicCompletionEventRow,
					episodicReviewEventRow,
				],
				...input,
			}),
		}),
	);

export const rewatchedEpisodicActivity = () =>
	decodeEpisodicActivity({
		watchCount: 2,
		episodeEvents: [],
		episodeProgress: [],
		collectionEvents: [],
		watchDays: [episodicRewatchWatchDayRow, episodicFirstWatchDayRow],
		parentEvents: [episodicCompletionEventRow, episodicRewatchCompletionEventRow],
	});
