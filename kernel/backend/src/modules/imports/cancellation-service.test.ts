import { expect } from "bun:test";

import { ImportRunId, IntegrationId, UserId } from "@ryot-io/contract/schema/brands";
import { withLayer } from "@ryot-io/testing/effect-test";
import { Context, Effect, Layer, Ref } from "effect";

import { makeImportsRepositoryTestLayer } from "#modules/imports/repository.test-support";
import { makeWorkflowEngineTestLayer } from "#testing/workflow-engine.test-support";

import { makeImportRunCancellationService } from "./cancellation-service";
import type { ImportsRepository } from "./repository";

const runId = ImportRunId.make("run-1");
const scope = { runId, userId: UserId.make("user-1") };

type RunControl = Effect.Success<ReturnType<ImportsRepository["Service"]["getRunControlForUser"]>>;

class FakeCancellation extends Context.Service<
	FakeCancellation,
	{ readonly events: Effect.Effect<ReadonlyArray<unknown>> }
>()("@ryot-io/kernel-backend/modules/imports/cancellation-service.test/FakeCancellation") {}

const makeLayer = (run: RunControl) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const events = yield* Ref.make<ReadonlyArray<unknown>>([]);
			let status = run?.status;
			return Layer.mergeAll(
				Layer.succeed(FakeCancellation, { events: Ref.get(events) }),
				makeWorkflowEngineTestLayer({
					interrupt: (workflow, executionId) =>
						Ref.update(events, (all) => [...all, { executionId, workflowName: workflow._tag }]),
				}),
				makeImportsRepositoryTestLayer({
					getRunControlForUser: (input) =>
						Effect.sync(() =>
							input.userId === scope.userId && run && status && input.runId === run.id
								? { ...run, status }
								: null,
						),
					cancelIngestion: () =>
						Ref.update(events, (all) => [...all, "requested"]).pipe(
							Effect.andThen(
								Effect.sync(() => {
									status = "cancelling";
									return true;
								}),
							),
						),
				}),
			);
		}),
	);

const integrationId = IntegrationId.make("integration-1");

for (const [integration, workflowName] of [
	[null, "ProcessImportRunWorkflow"],
	[integrationId, "ProcessIntegrationRunWorkflow"],
] as const) {
	withLayer(() => makeLayer({ id: runId, status: "pending", integrationId: integration })).effect(
		`marks a pending run cancelling before interrupting ${workflowName}`,
		() =>
			Effect.gen(function* () {
				expect(yield* (yield* makeImportRunCancellationService).cancelRun(scope)).toEqual({
					id: runId,
				});
				expect(yield* (yield* FakeCancellation).events).toEqual([
					"requested",
					{ workflowName, executionId: runId },
				]);
			}),
	);
}

withLayer(() => makeLayer({ id: runId, integrationId, status: "cancelling" })).effect(
	"interrupts again when a cancellation is repeated, in case the first never arrived",
	() =>
		Effect.gen(function* () {
			yield* (yield* makeImportRunCancellationService).cancelRun(scope);
			expect(yield* (yield* FakeCancellation).events).toEqual([
				"requested",
				{ executionId: runId, workflowName: "ProcessIntegrationRunWorkflow" },
			]);
		}),
);

withLayer(() => makeLayer({ id: runId, integrationId, status: "cancelled" })).effect(
	"accepts a repeated cancellation for a cancelled run",
	() =>
		Effect.gen(function* () {
			expect(yield* (yield* makeImportRunCancellationService).cancelRun(scope)).toEqual({
				id: runId,
			});
			expect(yield* (yield* FakeCancellation).events).toEqual([]);
		}),
);

for (const status of ["completed", "failed", "expired"] as const) {
	withLayer(() => makeLayer({ status, id: runId, integrationId: null })).effect(
		`rejects cancellation for a ${status} run`,
		() =>
			Effect.gen(function* () {
				const error = yield* Effect.flip(
					(yield* makeImportRunCancellationService).cancelRun(scope),
				);
				expect(error).toMatchObject({ reason: { runId, status, code: "run-not-cancellable" } });
				expect(yield* (yield* FakeCancellation).events).toEqual([]);
			}),
	);
}

withLayer(() => makeLayer({ id: runId, integrationId, status: "running" })).effect(
	"returns not found for missing and foreign runs",
	() =>
		Effect.gen(function* () {
			const service = yield* makeImportRunCancellationService;
			for (const input of [
				{ ...scope, runId: ImportRunId.make("missing") },
				{ ...scope, userId: UserId.make("foreign-user") },
			]) {
				const error = yield* Effect.flip(service.cancelRun(input));
				expect(error).toMatchObject({ reason: { runId: input.runId, code: "run-not-found" } });
			}
			expect(yield* (yield* FakeCancellation).events).toEqual([]);
		}),
);
