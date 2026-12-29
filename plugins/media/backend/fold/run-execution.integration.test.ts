import { expect } from "bun:test";

import { stampExecutionSource } from "@ryot-io/contract/modules/ryotql/request";
import { EntityId, EventId, PluginRevisionId } from "@ryot-io/contract/schema/brands";
import { RyotQLService } from "@ryot-io/kernel-backend/modules/ryotql/service";
import { type FoldEventChange, FoldInput } from "@ryot-io/plugin-backend-sdk/folds";
import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { layer } from "@ryot-io/testing/effect-test";
import { Effect, Layer, Schema } from "effect";

import {
	insertEntities,
	insertEpisodicTitle,
	insertEvents,
	libraryId,
	linkToLibrary,
	mediaDatabaseLayer,
	type MediaEvent,
	mediaPluginId,
} from "../../tests/media-database";
import definition from "../media-fold.sandbox";
import type { MediaFoldValue } from "./history";

const { manifest } = definition;

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
const movies = Array.from({ length: 10 }, (_, index) => `movie-${index}`);
const books = Array.from({ length: 10 }, (_, index) => `book-${index}`);
const shows = Array.from({ length: 5 }, (_, index) => `show-${index}`);
const longEpisodes = Array.from({ length: 1050 }, (_, index) => `show-long-e${index}`);
const runningEpisodes = Array.from({ length: 50 }, (_, index) => `show-running-e${index}`);
const subjects = [...movies, ...books, ...shows];
const properties = { consumptionBasis: { total: 120, unit: "minutes", property: "runtime" } };

const seed = Effect.gen(function* () {
	yield* insertEntities([
		...movies.map((id) => ({ id, slug: "movie" })),
		...books.map((id) => ({ id, slug: "book" })),
	]);
	for (const show of shows) {
		yield* insertEpisodicTitle(show, "show", [
			{ days: -30, id: `${show}-e1` },
			{ days: -20, id: `${show}-e2` },
		]);
	}
	yield* insertEpisodicTitle(
		"show-long",
		"show",
		longEpisodes.map((id) => ({ id, days: -30 })),
		{ productionStatus: "Ended" },
	);
	yield* insertEpisodicTitle(
		"show-running",
		"show",
		runningEpisodes.map((id) => ({ id, days: -30 })),
	);
	yield* linkToLibrary("owner", "in-media-library", [...movies.slice(0, 5), ...shows]);
	yield* insertEvents([
		...movies.flatMap((id, index) =>
			Array.from({ length: 30 + 15 * index }, (_, event): MediaEvent => ({
				properties,
				entityId: id,
				occurredAt: at(event),
				id: `${id}-progress-${event}`,
				slug: event % 10 === 9 ? "complete" : "progress",
			})),
		),
		...books.map((id, index): MediaEvent => ({
			properties,
			entityId: id,
			slug: "progress",
			id: `${id}-progress`,
			occurredAt: at(index),
		})),
		{
			properties,
			slug: "progress",
			entityId: "book-0",
			occurredAt: at(20),
			id: "book-0-library-progress",
			sessionEntityId: libraryId("owner"),
		},
		...[
			{ show: "show-long", episodes: longEpisodes },
			{ show: "show-running", episodes: runningEpisodes },
		].flatMap(({ show, episodes }) =>
			episodes.map((id, index): MediaEvent => ({
				properties,
				entityId: id,
				slug: "complete",
				id: `${id}-complete`,
				sessionEntityId: show,
				occurredAt: at(index),
			})),
		),
		...shows.flatMap((show): ReadonlyArray<MediaEvent> => [
			{
				properties,
				occurredAt: at(1),
				sessionEntityId: show,
				entityId: `${show}-e1`,
				id: `${show}-e1-complete`,
				slug: show === "show-4" ? "progress" : "complete",
			},
			{ properties, entityId: show, slug: "progress", occurredAt: at(2), id: `${show}-progress` },
		]),
	]);
});

const run = Effect.fnUntraced(function* (
	subjectEntityIds: ReadonlyArray<string>,
	updating: ReadonlySet<string> = new Set(),
	replayed: null | MediaFoldValue = null,
	changes: ReadonlyArray<FoldEventChange> = [],
) {
	const service = yield* RyotQLService;
	const calls: Record<string, number> = {};
	const host = defineSandboxTestHost(manifest, {
		executeRyotql: (request) => {
			const queries = request.source.kind === "inline" ? request.source.document.queries : {};
			for (const name of Object.keys(queries)) {
				calls[name] = (calls[name] ?? 0) + 1;
			}
			return service
				.executeForUser(
					"owner",
					null,
					"plugin",
					{ ...request, source: stampExecutionSource("media", request.source) },
					"internal",
					"standard",
					{ pluginId: mediaPluginId, pluginRevisionId: PluginRevisionId.make("media-revision") },
				)
				.pipe(Effect.orDie);
		},
	});
	const input = yield* Schema.decodeEffect(FoldInput)({
		subjects: subjectEntityIds.map((subjectEntityId) => ({
			absorbed: [],
			subjectEntityId,
			...(updating.has(subjectEntityId)
				? { changes, value: { occurrences: [] } }
				: { changes: null, value: replayed }),
		})),
	});
	const output = yield* definition.run(input, host);
	return { calls, subjects: output.subjects };
});

const watched = (count: number) =>
	runningEpisodes
		.slice(-count)
		.map((id, index): FoldEventChange => ({
			before: null,
			after: {
				properties,
				revision: 1,
				orderKey: `${id}-complete`,
				eventSchemaSlug: "complete",
				entityId: EntityId.make(id),
				entitySchemaSlug: "show-episode",
				id: EventId.make(`${id}-complete`),
				sessionEntityId: EntityId.make("show-running"),
				occurredAt: at(runningEpisodes.length - count + index).toISOString(),
				orderCreatedAt: at(runningEpisodes.length - count + index).toISOString(),
			},
		}));

const compare = Effect.fnUntraced(function* (
	subjectEntityIds: ReadonlyArray<string>,
	updating: ReadonlySet<string> = new Set(),
) {
	const shared = yield* run(subjectEntityIds, updating);
	const alone = yield* Effect.forEach(subjectEntityIds, (id) => run([id], updating));
	expect(shared.subjects).toEqual(alone.flatMap((result) => result.subjects));
	return shared;
});

const heavy = Array.from({ length: 2 }, (_, index) => `heavy-${index}`);

const seedHeavy = Effect.gen(function* () {
	yield* insertEntities(heavy.map((id) => ({ id, slug: "movie" })));
	for (const id of heavy) {
		for (const start of [0, 550]) {
			yield* insertEvents(
				Array.from({ length: 550 }, (_, event): MediaEvent => ({
					properties,
					entityId: id,
					slug: "progress",
					occurredAt: at(start + event),
					id: `${id}-progress-${start + event}`,
				})),
			);
		}
	}
});

layer(
	Layer.effectDiscard(Effect.andThen(seed, seedHeavy)).pipe(
		Layer.provideMerge(mediaDatabaseLayer("media_fold_run")),
	),
	{ excludeTestServices: true },
)((test) => {
	test.effect(
		"replays a run's subjects from shared reads exactly as it replays each subject alone",
		() =>
			Effect.gen(function* () {
				const { calls, subjects: folded } = yield* compare(subjects);
				expect(
					folded.find(({ subjectEntityId }) => subjectEntityId === "movie-9")?.events,
				).toHaveLength(165);
				expect(calls).toEqual({ links: 1, items: 2, events: 1, subjects: 1, inventories: 1 });
			}),
	);

	test.effect("updates a run's subjects from shared reads exactly as it updates each alone", () =>
		Effect.gen(function* () {
			const updating = new Set(subjects.filter((_, index) => index % 2 === 1));
			const { calls, subjects: folded } = yield* compare(subjects, updating);
			expect(
				folded.find(({ subjectEntityId }) => subjectEntityId === "movie-0")?.relationships,
			).toHaveLength(1);
			expect(calls).toEqual({ links: 1, items: 2, events: 1, subjects: 1, inventories: 1 });
		}),
	);

	test.effect("lists each subject with more than a page of history and loads its events once", () =>
		Effect.gen(function* () {
			const { calls, subjects: folded } = yield* run(heavy);
			expect(calls).toEqual({ links: 1, events: 4, subjects: 1, eventIds: 4 });
			expect(folded.map(({ events }) => events.length)).toEqual(heavy.map(() => 1100));
		}),
	);

	test.effect("judges coverage over an inventory of more than a page, read on alone", () =>
		Effect.gen(function* () {
			const { calls, subjects: folded } = yield* compare(["show-0", "show-long"]);
			expect(calls).toMatchObject({ episodes: 2, inventories: 1 });
			expect(
				folded
					.find(({ subjectEntityId }) => subjectEntityId === "show-long")
					?.changes.flatMap((change) => (change.kind === "create" ? [change.entity] : [])),
			).toHaveLength(1);
		}),
	);

	test.effect("updates a show after many episodes change in as many reads as after one", () =>
		Effect.gen(function* () {
			const updated = yield* run(["show-running"], new Set(["show-running"]), null, watched(50));
			expect(updated.subjects[0]?.events).toHaveLength(50);
			expect(updated.calls).toEqual(
				(yield* run(["show-running"], new Set(["show-running"]), null, watched(1))).calls,
			);
		}),
	);

	test.effect("reads no inventory where the replay restores its stored coverage completion", () =>
		Effect.gen(function* () {
			const source = "show-0-e1-complete";
			const stored: MediaFoldValue = {
				occurrences: [
					{
						covered: 1,
						silent: false,
						written: null,
						rule: "coverage",
						status: "suppressed",
						sourceEventId: source,
						key: `coverage:${source}`,
					},
				],
			};
			const { calls } = yield* run(["show-0"], new Set(), stored);
			expect(calls).toEqual({ links: 1, items: 1, events: 1, subjects: 1 });
		}),
	);

	test.effect("fails a run whose subject cannot be read", () =>
		Effect.gen(function* () {
			expect((yield* Effect.exit(run(["absent"])))._tag).toBe("Failure");
		}),
	);
});
