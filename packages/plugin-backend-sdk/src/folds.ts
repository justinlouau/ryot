import {
	FOLD_LIMITS,
	type FoldCursor,
	FoldEventChange,
	FoldEventImage,
	FoldInput,
	FoldOutput,
	FoldRefresh,
	FoldResult,
	type FoldRollupBucket,
	type FoldRollupRow,
	FoldSubjectInput,
	type FoldSubjectOutput,
} from "@ryot-io/contract/modules/events/folds";
import type {
	PluginFoldDeclaration,
	PluginFoldRollup,
} from "@ryot-io/contract/modules/plugins/manifest/folds";
import type { RowsPageInfo } from "@ryot-io/contract/modules/ryotql/language";
import { SANDBOX_RESULT_MAX_BYTES } from "@ryot-io/contract/modules/scripts/wire";
import { Array, Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { type FoldSubjectFields, foldSubjectRows } from "@ryot-io/ryotql-recipes/fold-events";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { jsonByteLength } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";

import type { ScriptHost } from "./core/script-host";
import type { SandboxManifest } from "./core/script-manifest";
import {
	type DefinitionIdentity,
	type GenericScriptDefinition,
	SANDBOX_SCRIPT_DEFINITION,
} from "./driver";

export {
	FoldInput,
	FoldOutput,
	FoldResult,
	FoldRefresh,
	FOLD_LIMITS,
	FoldEventImage,
	FoldEventChange,
	FoldSubjectInput,
};

export type FoldValueResult<Value> = Omit<FoldResult, "value"> & { readonly value: Value };

/** A fold run as `load` sees it: its subjects in input order, and those of them that replay. */
export type FoldRun<Value> = {
	readonly replaying: ReadonlyArray<ReplayedSubject<Value>>;
	readonly subjectEntityIds: ReadonlyArray<FoldSubjectInput["subjectEntityId"]>;
};

type FoldManifest = Extract<SandboxManifest, { readonly kind: "fold" }>;

type ReplayedSubject<Value> = FoldedSubject<Value> & { readonly value: null | Value };

type FoldedSubject<Value> = {
	readonly subjectEntityId: FoldSubjectInput["subjectEntityId"];
	readonly absorbed: ReadonlyArray<{
		readonly value: Value;
		readonly ids: FoldSubjectInput["absorbed"][number]["ids"];
	}>;
};

/** What a result keeps free for its `next`. */
const CURSOR_BYTES = 4096;

export class FoldOutputTooLargeError extends Schema.TaggedError<
	FoldOutputTooLargeError,
	{ readonly brand: unique symbol }
>()("FoldOutputTooLargeError", { message: Schema.String }) {}

/**
 * The part of a run's outputs after `after` that one result can carry, beside what every part repeats.
 * Rows go in key order within each subject, so parts of the same history neither repeat nor skip one,
 * and an event's projection stays with the rollup rows of its key. However much is repeated, a part has
 * room for some rows, so large values do not split a small result into more parts than a run may have.
 * Rows of one key that do not fit a result of their own fail the run.
 */
const outputPart = (
	subjects: ReadonlyArray<FoldSubjectOutput>,
	after: undefined | FoldCursor,
): Effect.Effect<FoldOutput, FoldOutputTooLargeError> => {
	const withoutRows = subjects.map((subject) => ({ ...subject, events: [], rollups: {} }));
	const repeated = jsonByteLength({ subjects: withoutRows }) ?? 0;
	const most = SANDBOX_RESULT_MAX_BYTES - CURSOR_BYTES - repeated;
	const room = Math.min(
		most,
		Math.max(FOLD_LIMITS.partBytes - repeated, FOLD_LIMITS.partBytes / 8),
	);
	let bytes = 0;
	let last: undefined | FoldCursor;
	let next: undefined | FoldCursor;
	const start = after
		? subjects.findIndex(({ subjectEntityId }) => subjectEntityId === after.subjectEntityId)
		: 0;
	const part: Array<FoldSubjectOutput> = [];
	for (const [index, subject] of subjects.entries()) {
		const sizes = new Map<string, number>();
		const count = (key: string, row: unknown) =>
			sizes.set(key, (sizes.get(key) ?? 0) + (jsonByteLength(row) ?? 0) + 1);
		if (index >= start && next === undefined) {
			for (const event of subject.events) {
				count(event.eventId, event);
			}
			for (const [key, rows] of Object.entries(subject.rollups ?? {})) {
				count(key, { [key]: rows });
			}
		}
		const keys = new Set<string>();
		for (const [key, size] of [...sizes].sort(([left], [right]) => compareCodeUnits(left, right))) {
			if (after && index === start && compareCodeUnits(key, after.key) <= 0) {
				continue;
			}
			if (last && bytes + size > room) {
				next = last;
				break;
			}
			if (size > most) {
				return Effect.fail(
					new FoldOutputTooLargeError({
						message: `The outputs of '${key}' do not fit a result beside the ${repeated} bytes every part repeats`,
					}),
				);
			}
			bytes += size;
			keys.add(key);
			last = { key, subjectEntityId: subject.subjectEntityId };
		}
		part.push({
			...subject,
			events: subject.events.filter(({ eventId }) => keys.has(eventId)),
			...(subject.rollups === undefined
				? {}
				: {
						rollups: Object.fromEntries(
							Object.entries(subject.rollups).filter(([key]) => keys.has(key)),
						),
					}),
		});
	}
	return Effect.succeed({ subjects: part, ...(next === undefined ? {} : { next }) });
};

/**
 * A fold. `subjects`, `events` and `rollups` are what the build declares as the manifest's `folds`,
 * one entry per subject. `load` reads once, for the whole run, what its subjects' handlers share. `value` decodes
 * what each subject returned last time and the values it absorbed; one that does not decode fails the
 * run. A subject without a value, or whose changes are null, replays; any other updates from its
 * changes.
 */
export const defineFold = <Value extends Schema.Codec<unknown, unknown>, Loaded, E>(
	definition: DefinitionIdentity &
		PluginFoldDeclaration & {
			readonly value: Value;
			readonly load: (run: FoldRun<Value["Type"]>, host: ScriptHost) => Effect.Effect<Loaded, E>;
			readonly replay: (
				subject: ReplayedSubject<Value["Type"]>,
				host: ScriptHost,
				loaded: Loaded,
			) => Effect.Effect<FoldValueResult<Value["Type"]>, E>;
			readonly update: (
				subject: FoldedSubject<Value["Type"]> & {
					readonly value: Value["Type"];
					readonly changes: ReadonlyArray<FoldEventChange>;
				},
				host: ScriptHost,
				loaded: Loaded,
			) => Effect.Effect<FoldValueResult<Value["Type"]>, E>;
		},
): DefinitionIdentity &
	PluginFoldDeclaration &
	Omit<GenericScriptDefinition<FoldManifest, typeof FoldInput, typeof FoldOutput, never>, "run"> & {
		readonly run: (
			input: FoldInput,
			host: ScriptHost,
		) => Effect.Effect<FoldOutput, E | Schema.SchemaError | FoldOutputTooLargeError>;
	} => {
	const codec = Schema.toCodecJson(definition.value);
	const decode = Schema.decodeUnknownEffect(codec);
	const encode = Schema.encodeEffect(codec);
	return {
		input: FoldInput,
		output: FoldOutput,
		slug: definition.slug,
		name: definition.name,
		events: definition.events,
		subjects: definition.subjects,
		definitionType: SANDBOX_SCRIPT_DEFINITION,
		manifest: { kind: "fold", slug: definition.slug, name: definition.name },
		...(definition.rollups === undefined ? {} : { rollups: definition.rollups }),
		run: (input, host) =>
			Effect.gen(function* () {
				const subjects = yield* Effect.forEach(
					input.subjects,
					({ value, changes, absorbed, subjectEntityId }) =>
						Effect.gen(function* () {
							return {
								changes,
								subjectEntityId,
								value: value === null ? null : yield* decode(value),
								absorbed: yield* Effect.forEach(absorbed, ({ ids, value: absorbedValue }) =>
									Effect.map(decode(absorbedValue), (decoded) => ({ ids, value: decoded })),
								),
							};
						}),
				);
				const loaded = yield* definition.load(
					{
						subjectEntityIds: subjects.map(({ subjectEntityId }) => subjectEntityId),
						replaying: subjects.filter(({ value, changes }) => value === null || changes === null),
					},
					host,
				);
				const folded = yield* Effect.forEach(subjects, ({ value, changes, ...subject }) =>
					Effect.gen(function* () {
						const result =
							value === null || changes === null
								? yield* definition.replay({ ...subject, value }, host, loaded)
								: yield* definition.update({ ...subject, value, changes }, host, loaded);
						return {
							...result,
							value: yield* encode(result.value),
							subjectEntityId: subject.subjectEntityId,
						};
					}),
				);
				return yield* outputPart(folded, input.after);
			}),
	};
};

type FoldRow = FoldSubjectFields & { readonly id: string };

type FoldPage<Row> = {
	readonly items: ReadonlyArray<Row>;
	readonly pageInfo: Pick<typeof RowsPageInfo.Type, "hasMore" | "nextCursor">;
};

type FoldRowsRead<Row extends FoldRow, E, R> = {
	readonly pageSize: number;
	/** The IDs of the subjects' rows, read with no join the filter does not need. */
	readonly loadIds: (
		subjectEntityIds: ReadonlyArray<string>,
		after: string | undefined,
	) => Effect.Effect<FoldPage<{ readonly id: string }>, E, R>;
	/** The subjects' rows, or only those of `ids`. */
	readonly loadPage: (
		subjectEntityIds: ReadonlyArray<string>,
		ids: undefined | ReadonlyArray<string>,
		after: string | undefined,
	) => Effect.Effect<FoldPage<Row>, E, R>;
};

/**
 * The rows of `subjectEntityIds` under each of them, in no particular order. A page joins and sorts
 * every row still unread before it returns some, so the rows are listed by ID and then loaded once each.
 */
export const readFoldRows = <Row extends FoldRow, E, R>({
	loadIds,
	loadPage,
	pageSize,
	subjectEntityIds,
}: FoldRowsRead<Row, E, R> & { readonly subjectEntityIds: ReadonlyArray<string> }) =>
	Effect.gen(function* () {
		const listed = yield* readAllPages((after) => loadIds(subjectEntityIds, after));
		const rows = yield* Effect.forEach(Array.chunksOf(listed.items, pageSize), (items) => {
			const ids = items.map(({ id }) => id);
			return readAllPages((after) => loadPage(subjectEntityIds, ids, after));
		});
		return foldSubjectRows(
			subjectEntityIds,
			rows.flatMap(({ items }) => items),
		);
	});

/**
 * The rows of a fold run's subjects, given how many each has. Subjects whose rows share a page are read
 * together and one with more than a page alone, so that no page joins and sorts another page's rows. A
 * subject with no rows is not read.
 */
export const readFoldSubjects = <Row extends FoldRow, E, R>({
	counts,
	...read
}: FoldRowsRead<Row, E, R> & {
	readonly counts: ReadonlyArray<{ readonly id: string; readonly count: number }>;
}) =>
	Effect.gen(function* () {
		const groups: { rows: number; ids: string[] }[] = [];
		const counted = counts.filter(({ count }) => count > 0);
		for (const { id, count } of counted.sort((left, right) => right.count - left.count)) {
			const group = groups.find(({ rows }) => rows + count <= read.pageSize);
			if (group) {
				group.rows += count;
				group.ids.push(id);
			} else {
				groups.push({ ids: [id], rows: count });
			}
		}
		const grouped = yield* Effect.forEach(groups, ({ ids, rows }) =>
			rows > read.pageSize
				? readFoldRows({ ...read, subjectEntityIds: ids })
				: Effect.map(
						readAllPages((after) => read.loadPage(ids, undefined, after)),
						({ items }) => foldSubjectRows(ids, items),
					),
		);
		return new Map(grouped.flatMap((rows) => Array.fromIterable(rows)));
	});

/**
 * Splits an incremental fold's change list: `retracted` holds what left the subject's history (deleted
 * events and the old side of updates), `added` what joined it, and `ids` every changed event.
 */
export const foldChangeImages = (changes: ReadonlyArray<FoldEventChange>) => ({
	added: changes.flatMap(({ after }) => (after ? [after] : [])),
	retracted: changes.flatMap(({ before }) => (before ? [before] : [])),
	ids: new Set<string>(
		changes.flatMap(({ after, before }) =>
			[before?.id, after?.id].flatMap((id) => (id === undefined ? [] : [id])),
		),
	),
});

/**
 * A row key's entry in a result's `rollups` for one row of `declaration`: each declared dimension and
 * measure by name, and the bucket that places the row on a reporting day.
 */
export const foldRollupRow = <const Declaration extends PluginFoldRollup>(
	declaration: Declaration,
	row: {
		readonly bucket: FoldRollupBucket;
		readonly measures: {
			readonly [Name in Declaration["measures"][number]["name"]]: null | number;
		};
		readonly dimensions: {
			readonly [Name in Declaration["dimensions"][number]["name"]]: null | string;
		};
	},
): Readonly<Record<string, FoldRollupRow>> => ({ [declaration.slug]: row });
