import { expect } from "bun:test";

import type { FoldCursor, FoldSubjectOutput } from "@ryot-io/contract/modules/events/folds";
import { SANDBOX_RESULT_MAX_BYTES } from "@ryot-io/contract/modules/scripts/wire";
import { EntityId, EventId, RelationshipId } from "@ryot-io/contract/schema/brands";
import {
	defineFold,
	FOLD_LIMITS,
	FoldInput,
	FoldOutputTooLargeError,
	type FoldRun,
	readFoldRows,
} from "@ryot-io/plugin-backend-sdk/folds";
import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";
import { jsonByteLength } from "@ryot-io/ts-utils/json";

const Value = Schema.Struct({ folds: Schema.Int });

const loads: Array<FoldRun<typeof Value.Type>> = [];

const definition = defineFold({
	slug: "fold",
	name: "Fold",
	value: Value,
	events: [{ owner: { kind: "self" }, eventSchemaSlug: "progress" }],
	subjects: [{ entityProperties: [], owner: { kind: "self" }, entitySchemaSlug: "bed" }],
	load: (run) =>
		Effect.sync(() => {
			loads.push(run);
			return run.subjectEntityIds.length * 1000;
		}),
	update: ({ value, changes }, _host, loaded) =>
		Effect.succeed({
			events: [],
			changes: [],
			relationships: [],
			value: { folds: loaded + value.folds + 100 + changes.length },
		}),
	replay: ({ value, absorbed }, _host, loaded) =>
		Effect.succeed({
			events: [],
			changes: [],
			relationships: [],
			value: {
				folds:
					loaded +
					(value?.folds ?? 0) +
					absorbed.reduce((sum, absorbedValue) => sum + absorbedValue.value.folds, 0),
			},
		}),
});

const run = (subjects: ReadonlyArray<(typeof FoldInput.Encoded)["subjects"][number]>) =>
	Schema.decodeEffect(FoldInput)({ subjects }).pipe(
		Effect.flatMap((input) =>
			definition.run(input, defineSandboxTestHost(definition.manifest, {})),
		),
	);

it.effect(
	"loads once for the run, then replays a subject without a value or changes and updates one with both, answering in order",
	() =>
		Effect.gen(function* () {
			loads.length = 0;
			const output = yield* run([
				{ value: null, changes: [], absorbed: [], subjectEntityId: "first" },
				{
					changes: null,
					value: { folds: 1 },
					subjectEntityId: "second",
					absorbed: [{ ids: {}, value: { folds: 2 } }],
				},
				{ changes: [], absorbed: [], value: { folds: 1 }, subjectEntityId: "third" },
			]);
			expect(
				output.subjects.map(({ value, subjectEntityId }) => ({ value, subjectEntityId })),
			).toEqual<unknown>([
				{ value: { folds: 3000 }, subjectEntityId: "first" },
				{ value: { folds: 3003 }, subjectEntityId: "second" },
				{ value: { folds: 3101 }, subjectEntityId: "third" },
			]);
			expect(loads).toEqual<unknown>([
				{
					subjectEntityIds: ["first", "second", "third"],
					replaying: [
						{ value: null, changes: [], absorbed: [], subjectEntityId: "first" },
						{
							changes: null,
							value: { folds: 1 },
							subjectEntityId: "second",
							absorbed: [{ ids: {}, value: { folds: 2 } }],
						},
					],
				},
			]);
		}),
);

it.effect("fails a run whose stored or absorbed value does not decode", () =>
	Effect.gen(function* () {
		const stored = yield* Effect.exit(
			run([{ changes: [], absorbed: [], value: { folds: "one" }, subjectEntityId: "first" }]),
		);
		const absorbed = yield* Effect.exit(
			run([
				{
					value: null,
					changes: null,
					subjectEntityId: "first",
					absorbed: [{ ids: {}, value: { other: true } }],
				},
			]),
		);
		expect(stored._tag).toBe("Failure");
		expect(absorbed._tag).toBe("Failure");
	}),
);

it.effect("returns outputs too large for one result in parts that hold every row once", () =>
	Effect.gen(function* () {
		const ids = Array.from({ length: 7 }, (_, index) => `row-${index}`);
		const text = "x".repeat(FOLD_LIMITS.partBytes / 6);
		const repeated = { text: "x".repeat(FOLD_LIMITS.partBytes / 4) };
		const large = defineFold({
			value: Value,
			slug: "large",
			name: "Large",
			load: () => Effect.void,
			update: () => Effect.die("unused"),
			events: [{ owner: { kind: "self" }, eventSchemaSlug: "progress" }],
			subjects: [{ entityProperties: [], owner: { kind: "self" }, entitySchemaSlug: "bed" }],
			replay: ({ subjectEntityId }) =>
				Effect.succeed({
					changes: [],
					value: { folds: 1 },
					rollups: { "no-event": {}, [`${subjectEntityId}-row-0`]: {} },
					relationships: [
						{
							properties: repeated,
							relationshipId: RelationshipId.make(`${subjectEntityId}-link`),
						},
					],
					events: ids
						.toReversed()
						.map((id) => ({
							properties: { text },
							eventId: EventId.make(`${subjectEntityId}-${id}`),
						})),
				}),
		});
		const subjects = ["second", "first"].map((id) => ({
			value: null,
			absorbed: [],
			changes: null,
			subjectEntityId: EntityId.make(id),
		}));
		const part = (after: undefined | FoldCursor) =>
			large.run(
				{ subjects, ...(after ? { after } : {}) },
				defineSandboxTestHost(large.manifest, {}),
			);
		const parts = [yield* part(undefined)];
		for (let next = parts[0]?.next; next && parts.length < 9; next = parts.at(-1)?.next) {
			parts.push(yield* part(next));
		}
		const rows = (read: (subject: FoldSubjectOutput) => ReadonlyArray<string>) =>
			parts.flatMap((output) =>
				output.subjects.flatMap((subject) =>
					read(subject).map((key) => `${subject.subjectEntityId}:${key}`),
				),
			);
		expect(rows(({ events }) => events.map(({ eventId }) => eventId)).sort()).toEqual(
			["first", "second"].flatMap((subject) => ids.map((id) => `${subject}:${subject}-${id}`)),
		);
		expect(rows(({ rollups = {} }) => Object.keys(rollups)).sort()).toEqual([
			"first:first-row-0",
			"first:no-event",
			"second:no-event",
			"second:second-row-0",
		]);
		expect(parts).toHaveLength(7);
		expect(
			parts.every((output) => (jsonByteLength(output) ?? Infinity) < FOLD_LIMITS.partBytes * 1.01),
		).toBe(true);
	}),
);

it.effect("returns a small result whole beside values that alone pass the size of a part", () =>
	Effect.gen(function* () {
		const text = "x".repeat(FOLD_LIMITS.valueBytes * 0.95);
		const heavy = defineFold({
			slug: "heavy",
			name: "Heavy",
			load: () => Effect.void,
			update: () => Effect.die("unused"),
			value: Schema.Struct({ text: Schema.String }),
			events: [{ owner: { kind: "self" }, eventSchemaSlug: "progress" }],
			subjects: [{ entityProperties: [], owner: { kind: "self" }, entitySchemaSlug: "bed" }],
			replay: ({ subjectEntityId }) =>
				Effect.succeed({
					changes: [],
					value: { text },
					relationships: [],
					events: ["a", "b"].map((id) => ({
						properties: {},
						eventId: EventId.make(`${subjectEntityId}-${id}`),
					})),
				}),
		});
		const subjects = Array.from({ length: 13 }, (_, index) => ({
			value: null,
			absorbed: [],
			changes: null,
			subjectEntityId: EntityId.make(`bed-${index}`),
		}));
		const output = yield* heavy.run({ subjects }, defineSandboxTestHost(heavy.manifest, {}));
		expect(jsonByteLength(output) ?? 0).toBeGreaterThan(FOLD_LIMITS.partBytes);
		expect(output.next).toBeUndefined();
		expect(output.subjects.flatMap(({ events }) => events)).toHaveLength(26);
	}),
);

const withRows = (rowBytes: number) =>
	defineFold({
		value: Value,
		slug: "wide",
		name: "Wide",
		load: () => Effect.void,
		update: () => Effect.die("unused"),
		events: [{ owner: { kind: "self" }, eventSchemaSlug: "progress" }],
		subjects: [{ entityProperties: [], owner: { kind: "self" }, entitySchemaSlug: "bed" }],
		replay: () =>
			Effect.succeed({
				changes: [],
				value: { folds: 1 },
				events: ["a", "b", "c"].map((id) => ({
					eventId: EventId.make(id),
					properties: { text: "x".repeat(rowBytes) },
				})),
				relationships: ["a", "b"].map((id) => ({
					relationshipId: RelationshipId.make(id),
					properties: { text: "x".repeat(SANDBOX_RESULT_MAX_BYTES * 0.46875) },
				})),
			}),
	});

const widePart = (rowBytes: number, after?: FoldCursor) => {
	const fold = withRows(rowBytes);
	return fold.run(
		{
			...(after ? { after } : {}),
			subjects: [
				{ value: null, absorbed: [], changes: null, subjectEntityId: EntityId.make("bed") },
			],
		},
		defineSandboxTestHost(fold.manifest, {}),
	);
};

it.effect("keeps every part within a sandbox result, and fails on a row that fits none", () =>
	Effect.gen(function* () {
		const rowBytes = 180 * 1024;
		const parts = [yield* widePart(rowBytes)];
		for (let next = parts[0]?.next; next && parts.length < 4; next = parts.at(-1)?.next) {
			parts.push(yield* widePart(rowBytes, next));
		}
		expect(
			parts.map(({ subjects }) =>
				subjects.flatMap(({ events }) => events.map((row) => row.eventId)),
			),
		).toEqual([["a"], ["b"], ["c"]].map((ids) => ids.map((id) => EventId.make(id))));
		expect(
			parts.every((output) => (jsonByteLength(output) ?? Infinity) <= SANDBOX_RESULT_MAX_BYTES),
		).toBe(true);

		const failed = yield* Effect.flip(widePart(300 * 1024));
		expect(failed).toBeInstanceOf(FoldOutputTooLargeError);
	}),
);

const page = <Row>(items: ReadonlyArray<Row>, nextCursor: null | string) => ({
	items,
	pageInfo: { nextCursor, hasMore: nextCursor !== null },
});

it.effect("lists rows by ID and loads each of them once, a page at a time", () =>
	Effect.gen(function* () {
		const ids = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({ id }));
		const loaded: Array<undefined | ReadonlyArray<string>> = [];
		const rows = yield* readFoldRows({
			pageSize: 3,
			subjectEntityIds: ["subject"],
			loadIds: (_subjects, after) =>
				Effect.succeed(
					after === undefined ? page(ids.slice(0, 4), "more") : page(ids.slice(4), null),
				),
			loadPage: (_subjects, wanted = []) =>
				Effect.sync(() => {
					loaded.push(wanted);
					return page(
						wanted.map((id) => ({ id, foldSessionSubject: null, foldEntitySubject: "subject" })),
						null,
					);
				}),
		});
		expect(rows.get("subject")?.map(({ id }) => id)).toEqual(ids.map(({ id }) => id));
		expect(loaded).toEqual([["a", "b", "c"], ["d", "e", "f"], ["g"]]);
	}),
);
