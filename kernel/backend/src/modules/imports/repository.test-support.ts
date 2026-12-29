import type { IngestionIssue, IngestionOutcome } from "@ryot-io/contract/modules/imports/ingestion";
import { Effect, Layer } from "effect";

import { ImportsRepository } from "./repository";

export const makeImportsRepositoryTestLayer = (
	overrides: Partial<ImportsRepository["Service"]> = {},
) => Layer.mock(ImportsRepository, overrides);

export const makeImportBatchRecorder = (ordinal: number) => {
	const outcomes = new Map<string, IngestionOutcome>();
	const issues = new Map<string, IngestionIssue>();
	const methods = {
		getBatchIssues: () => Effect.sync(() => [...issues.values()].map((data) => ({ data }))),
		recordedOutcomeIds: (_scope, ids) =>
			Effect.sync(() => new Set(ids.filter((id) => outcomes.has(id)))),
		recordIssue: (_scope, issue) =>
			Effect.sync(() => {
				issues.set(issue.id, issue);
				return true;
			}),
		recordOutcome: (_scope, outcome) =>
			Effect.sync(() => {
				outcomes.set(outcome.operationId, outcome);
				return true;
			}),
		getCapture: () =>
			Effect.succeed({
				ordinal,
				id: "capture",
				state: "sealed",
				checkpoint: null,
				phase: "application",
				payload: { byteSize: 0, locator: "owned", checksum: "fingerprint" },
			}),
		getOutcomes: (_scope, ids) =>
			Effect.sync(
				() =>
					new Map(
						ids.flatMap((id) => {
							const outcome = outcomes.get(id);
							return outcome === undefined ? [] : [[id, outcome] as const];
						}),
					),
			),
	} satisfies Partial<ImportsRepository["Service"]>;
	return { issues, methods, outcomes };
};
