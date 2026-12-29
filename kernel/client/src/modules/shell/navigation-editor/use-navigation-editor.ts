import {
	type ApplicationArrangement,
	NAVIGATION_ENTRIES,
	type NavigationEntry,
	type ReplaceApplicationSelection,
} from "@ryot-io/contract/modules/applications/schemas";
import { useRyotMutation, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useRef, useState } from "react";

import { arrangedDestinations } from "#/modules/shell/destinations";
import {
	addableDestinations,
	addKey,
	moveKey,
	removeKey,
	sameKeys,
	toggleEntry,
} from "#/modules/shell/navigation-editor/draft";
import {
	editNavigationMutation,
	isNavigationConflict,
} from "#/modules/shell/navigation-editor/service";

export type NavigationEditorState = ReturnType<typeof useNavigationEditor>;

type NavigationEditorFailure = "failed" | "changed";

type Arrangement = typeof ApplicationArrangement.Type;

type Intent = Pick<
	typeof ReplaceApplicationSelection.Type,
	"hidden" | "selection" | "expectedRevision"
>;

type Session = {
	readonly active: boolean;
	readonly revision: null | number;
	readonly keys: readonly string[];
	readonly initial: readonly string[];
	readonly hidden: readonly NavigationEntry[];
	readonly initialHidden: readonly NavigationEntry[];
};

const seed = (active: boolean, arrangement: undefined | Arrangement): Session => ({
	active,
	keys: arrangement?.active ?? [],
	hidden: arrangement?.hidden ?? [],
	initial: arrangement?.active ?? [],
	revision: arrangement?.revision ?? null,
	initialHidden: arrangement?.hidden ?? [],
});

const intentKey = (intent: Intent) => JSON.stringify(intent);

export function useNavigationEditor(props: {
	readonly active: boolean;
	readonly refetch: () => void;
	readonly arrangement: undefined | Arrangement;
}) {
	const schedule = useRyotSchedule();
	const mutation = useRyotMutation(editNavigationMutation);
	const pending = useRef<null | {
		readonly key: string;
		readonly edit: typeof ReplaceApplicationSelection.Type;
	}>(null);
	const [session, setSession] = useState(() => seed(props.active, props.arrangement));
	const [failure, setFailure] = useState<null | NavigationEditorFailure>(null);
	const latest = props.arrangement;
	const pagesChanged = !sameKeys(session.keys, session.initial);
	const entriesChanged = NAVIGATION_ENTRIES.some(
		(entry) => session.hidden.includes(entry) !== session.initialHidden.includes(entry),
	);
	const isDirty = pagesChanged || entriesChanged;

	if (session.active !== props.active) {
		setSession(seed(props.active, latest));
		setFailure(null);
	} else if (latest !== undefined && session.revision !== latest.revision && !isDirty) {
		setSession(seed(props.active, latest));
	}

	const edit = (next: (keys: readonly string[]) => readonly string[]) => {
		setSession((current) => ({ ...current, keys: next(current.keys) }));
	};

	const submit = (intent: Intent) => {
		const key = intentKey(intent);
		const submission: typeof ReplaceApplicationSelection.Type =
			pending.current?.key === key
				? pending.current.edit
				: {
						...intent,
						idempotencyKey: createUuid(),
						submittedAt: new Date(schedule.now()).toISOString(),
					};
		pending.current = { key, edit: submission };
		setFailure(null);
		return mutation.mutateEffect(submission).pipe(
			Effect.match({
				onSuccess: (state) => {
					pending.current = null;
					return state;
				},
				onFailure: (error) => {
					if (isNavigationConflict(error)) {
						pending.current = null;
						setFailure("changed");
						props.refetch();
					} else {
						setFailure("failed");
					}
					return null;
				},
			}),
		);
	};

	const save = () => {
		if (!isDirty) {
			return Effect.succeed(true);
		}
		if (session.revision === null || latest === undefined) {
			return Effect.succeed(false);
		}
		return Effect.map(
			submit({
				expectedRevision: session.revision,
				selection: pagesChanged ? session.keys : latest.selection,
				...(entriesChanged ? { hidden: session.hidden } : {}),
			}),
			(state) => state !== null,
		);
	};

	const reset = () => {
		if (latest === undefined) {
			return;
		}
		void Effect.runPromise(
			submit({ hidden: [], selection: null, expectedRevision: latest.revision }).pipe(
				Effect.tap((state) =>
					Effect.sync(() => {
						if (state !== null) {
							setSession((current) => ({
								...current,
								hidden: [],
								initialHidden: [],
								keys: current.initial,
							}));
						}
					}),
				),
			),
		);
	};

	return {
		save,
		reset,
		failure,
		isDirty,
		keys: session.keys,
		hidden: session.hidden,
		isSaving: mutation.isPending,
		isReady: latest !== undefined,
		add: (key: string) => edit((keys) => addKey(keys, key)),
		remove: (key: string) => edit((keys) => removeKey(keys, key)),
		rows: latest === undefined ? [] : arrangedDestinations(latest, session.keys),
		addable: latest === undefined ? [] : addableDestinations(latest.catalog, session.keys),
		takeLatest: () => {
			setFailure(null);
			setSession(seed(props.active, latest));
		},
		move: (fromIndex: number, toIndex: number) => edit((keys) => moveKey(keys, fromIndex, toIndex)),
		canReset:
			latest !== undefined && (latest.selection !== null || latest.hidden !== undefined || isDirty),
		toggleEntry: (entry: NavigationEntry) => {
			setSession((current) => ({ ...current, hidden: toggleEntry(current.hidden, entry) }));
		},
		keepMine: () => {
			if (latest !== undefined) {
				setFailure(null);
				setSession((current) => ({ ...current, revision: latest.revision }));
			}
		},
	};
}
