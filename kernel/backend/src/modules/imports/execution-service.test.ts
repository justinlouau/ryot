import { expect } from "bun:test";

import type { IngestionRun } from "@ryot-io/contract/modules/imports/ingestion";
import { IntegrationId, PluginId } from "@ryot-io/contract/schema/brands";
import { it } from "@ryot-io/testing/effect-test";
import { Context, Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";

import { makeImportsRepositoryTestLayer } from "#modules/imports/repository.test-support";
import { DeferredCompletions } from "#platform/jobs/completion";
import { WorkflowExecutionNotifications } from "#platform/workflow/execution-notifications";
import { uncountedUsageLayer } from "#testing/effect";
import { makeWorkflowEngineTestLayer } from "#testing/workflow-engine.test-support";

import { IngestionCaptures } from "./capture-service";
import { IngestionExecution } from "./execution-service";
import {
	ingestionTestDatabase,
	ingestionTestRun,
	ingestionTestScope,
} from "./ingestion.test-support";
import { ImportWorkflowPinning } from "./workflow-pinning";

for (const mode of ["removal", "quarantine"] as const) {
	it.effect(`${mode} reconciles committed items with its retained-work cleanup policy`, () =>
		Effect.gen(function* () {
			const events: string[] = [];
			const reason = {
				installationId: "installation-1",
				code: "package-identity-conflict",
				pluginId: PluginId.make("plugin-1"),
			} as const;
			let run = ingestionTestRun({
				status: "cancelling",
				...(mode === "quarantine"
					? { failureReason: reason, integrationId: IntegrationId.make("integration-1") }
					: {}),
			});
			let applied = false;
			let polled = false;
			const completed = new Set<string>();
			const waiting = yield* Deferred.make<void>();
			const batch = {
				ordinal: 0,
				id: "batch",
				summary: [],
				captureId: "capture",
				state: "applying" as const,
				inputFingerprint: "fingerprint",
			};
			const dependencies = Layer.mergeAll(
				uncountedUsageLayer,
				Layer.succeed(DeferredCompletions, {
					complete: ({ executionId }) =>
						Effect.sync(() => {
							events.push(`wake:${executionId}`);
						}),
				}),
				WorkflowExecutionNotifications.layer,
				ingestionTestDatabase(),
				makeWorkflowEngineTestLayer(
					{
						interrupt: () =>
							Effect.sync(() => {
								events.push("interrupt");
							}),
					},
					({ executionId, workflowName }) =>
						Effect.gen(function* () {
							if (mode === "quarantine") {
								events.push(`${workflowName}:${executionId}`);
								return completed.has(executionId) ? "missing" : "active";
							}
							if (!polled) {
								polled = true;
								events.push("waiting");
								yield* Deferred.succeed(waiting, undefined);
								return "active";
							}
							events.push("join");
							return "settled";
						}),
				),
				makeImportsRepositoryTestLayer({
					hasStartedBatch: () => Effect.succeed(true),
					getIngestionRunControl: () => Effect.sync(() => run),
					listBatches: () => Effect.succeed([{ data: batch, result: null }]),
					takeIntegrationTurns: () =>
						Effect.succeed([
							{ deferredName: "turn", executionId: "next-run", workflowName: "integration-run" },
						]),
					releaseIngestionPins: () =>
						Effect.sync(() => {
							events.push("clear-pins");
							run = { ...run, pins: null };
							return true;
						}),
					finishActivities: () =>
						Effect.sync(() => {
							expect(applied).toBe(true);
							events.push("close-activities");
							return "cancelled" as const;
						}),
					settleIngestion: (input) =>
						Effect.sync(() => {
							if (mode === "quarantine") {
								expect(input.failureReason).toEqual(reason);
							}
							events.push(input.status);
							run = { ...run, status: input.status };
							return true;
						}),
				}),
				Layer.mock(IngestionCaptures)({
					stopWrites: () => Effect.void,
					cleanup: () =>
						Effect.sync(() => {
							expect(run.status).toBe("cancelled");
							events.push("delete-bytes");
						}),
				}),
				Layer.mock(ImportWorkflowPinning)({
					release: (executionId) =>
						Effect.sync(() => {
							expect(executionId).toBe("run-1-import");
							events.push("release-pin");
						}),
				}),
			);
			yield* Effect.gen(function* () {
				const execution = yield* IngestionExecution;
				const settlement = yield* execution
					.settle({
						status: "completed",
						scope: ingestionTestScope,
						retirementPolicy:
							mode === "quarantine" ? { reason, kind: "quarantine" } : { kind: "removal" },
						reconcile: () =>
							Effect.sync(() => {
								expect(events).toEqual(
									mode === "quarantine" ? ["interrupt"] : ["interrupt", "waiting", "join"],
								);
								events.push("reconcile");
								applied = true;
								return [];
							}),
					})
					.pipe(Effect.forkChild);
				if (mode === "removal") {
					yield* Deferred.await(waiting);
					expect(applied).toBe(false);
					yield* TestClock.adjust("1 second");
					expect(yield* Fiber.join(settlement)).toBe(true);
					expect(events).toEqual([
						"interrupt",
						"waiting",
						"join",
						"reconcile",
						"close-activities",
						"cancelled",
						"delete-bytes",
						"release-pin",
						"clear-pins",
					]);
				} else {
					expect(yield* Fiber.join(settlement)).toBe(true);
					yield* execution.cleanup(ingestionTestScope);
					expect(events).toEqual([
						"interrupt",
						"reconcile",
						"close-activities",
						"cancelled",
						"wake:next-run",
						"ProcessIntegrationRunWorkflow:run-1",
					]);
					expect(run.pins).not.toBeNull();
					completed.add(ingestionTestScope.runId);
					yield* execution.cleanup(ingestionTestScope);
					expect(events.at(-1)).toBe("ScriptExecutionWorkflow:run-1-import");
					expect(run.pins).not.toBeNull();
					completed.add("run-1-import");
					yield* execution.cleanup(ingestionTestScope);
					expect(events.slice(-3)).toEqual(["delete-bytes", "release-pin", "clear-pins"]);
				}
			}).pipe(
				Effect.provideContext(
					yield* Layer.build(
						Layer.effect(IngestionExecution, IngestionExecution.make).pipe(
							Layer.provide(dependencies),
						),
					),
				),
			);
		}),
	);
}

const executionOf = Effect.fn(function* (
	run: Partial<IngestionRun>,
	options: { readonly woken?: string[]; status: "active" | "missing" | "settled" },
) {
	const context = yield* Layer.build(
		Layer.effect(IngestionExecution, IngestionExecution.make).pipe(
			Layer.provide(
				Layer.mergeAll(
					uncountedUsageLayer,
					Layer.succeed(DeferredCompletions, {
						complete: ({ executionId }) => Effect.sync(() => options.woken?.push(executionId)),
					}),
					WorkflowExecutionNotifications.layer,
					ingestionTestDatabase(),
					Layer.mock(IngestionCaptures)({
						retire: () => Effect.void,
						stopWrites: () => Effect.void,
					}),
					Layer.mock(ImportWorkflowPinning)({ release: () => Effect.void }),
					makeImportsRepositoryTestLayer({
						listBatches: () => Effect.succeed([]),
						abortAdmission: () => Effect.succeed(true),
						hasStartedBatch: () => Effect.succeed(true),
						claimAdmissionAbort: () => Effect.succeed(true),
						getIngestionRunControl: () => Effect.succeed(ingestionTestRun(run)),
						takeIntegrationTurns: () =>
							Effect.succeed([
								{ deferredName: "turn", executionId: "next-run", workflowName: "integration-run" },
							]),
					}),
					makeWorkflowEngineTestLayer({ interrupt: () => Effect.void }, () =>
						Effect.succeed(options.status),
					),
				),
			),
		),
	);
	return Context.get(context, IngestionExecution);
});

it.effect("counts only an open run whose workflow ended as abandoned", () =>
	Effect.gen(function* () {
		const isAbandoned = Effect.fn(function* (
			run: Partial<IngestionRun>,
			status: "active" | "missing" | "settled",
		) {
			const execution = yield* executionOf(run, { status });
			return yield* execution.isAbandoned(ingestionTestScope);
		});
		for (const status of ["pending", "running", "cancelling"] as const) {
			expect(yield* isAbandoned({ status }, "settled")).toBe(true);
			expect(yield* isAbandoned({ status }, "missing")).toBe(false);
			expect(yield* isAbandoned({ status }, "active")).toBe(false);
		}
		expect(yield* isAbandoned({ status: "completed" }, "settled")).toBe(false);
	}),
);

it.effect("wakes the next delivery when one that was never admitted is aborted", () =>
	Effect.gen(function* () {
		const woken: string[] = [];
		const integrationId = IntegrationId.make("integration-1");
		const execution = yield* executionOf(
			{ plan: null, integrationId, status: "cancelling" },
			{ woken, status: "missing" },
		);
		expect(yield* execution.abortAdmission(ingestionTestScope)).toBe(true);
		expect(woken).toEqual(["next-run"]);
	}),
);

it.effect("fails a run whose chunks were written without a script workflow", () =>
	Effect.gen(function* () {
		const execution = yield* executionOf({ status: "running" }, { status: "missing" });
		expect(
			yield* execution.prepareSettlement({
				status: "failed",
				scope: ingestionTestScope,
				reconcile: () => Effect.succeed([]),
			}),
		).toBe("failed");
	}),
);
