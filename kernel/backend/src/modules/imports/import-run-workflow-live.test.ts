import { expect } from "bun:test";
import { tmpdir } from "node:os";

import { BunFileSystem } from "@effect/platform-bun";
import { SandboxRunError } from "@ryot-io/contract/errors";
import { AutomationExecutionId } from "@ryot-io/contract/schema/brands";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { ExecutionFileStore } from "@ryot-io/sandbox/host/execution-files";
import { it } from "@ryot-io/testing/effect-test";
import { objectContaining } from "@ryot-io/testing/matchers";
import { Effect, Layer } from "effect";
import { WorkflowInstance } from "effect/workflow/WorkflowEngine";

import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { makeDefinitionRepositoryTestLayer } from "#modules/definitions/repository.test-support";
import { makeImportsRepositoryTestLayer } from "#modules/imports/repository.test-support";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { makeAppConfigLayer, workflowAccountsTestLayer } from "#testing/effect";
import {
	executeTestActivity,
	makeWorkflowEngineTestLayer,
} from "#testing/workflow-engine.test-support";

import { IngestionCaptures } from "./capture-service";
import { IngestionExecution } from "./execution-service";
import { ProcessImportRunWorkflow } from "./import-run-workflow";
import { runProcessImportRunWorkflow } from "./import-run-workflow-live";
import {
	ingestionTestDatabase,
	ingestionTestNow,
	ingestionTestRun,
	ingestionTestScope,
	ingestionTestState,
} from "./ingestion.test-support";
import { ImportSourceStateStore } from "./runtime/source-state-store";

const command = rootLifecycleCommand({
	source: "import",
	lane: "background",
	itemIdentity: "root",
	importRunId: ingestionTestScope.runId,
	accountUserId: ingestionTestScope.userId,
	occurredAt: IsoUtcString.make(ingestionTestNow),
	initiator: { kind: "user", id: ingestionTestScope.userId },
	executionId: AutomationExecutionId.make(ingestionTestScope.runId),
});
const files = { export: { byteSize: 10, checksum: "checksum", locator: "stored-export" } };

const rootCase = (
	status: "running" | "cancelling",
	sealed: boolean,
	failure: "none" | "source" | "suspend",
	cancelAtStart = false,
) =>
	Effect.gen(function* () {
		let run = ingestionTestRun({ status, collectionSealed: sealed });
		const calls: unknown[] = [];
		const settlements: string[] = [];
		const instance = WorkflowInstance.initial(ProcessImportRunWorkflow, ingestionTestScope.runId);
		instance.suspended = failure === "suspend";
		const dependencies = Layer.mergeAll(
			workflowAccountsTestLayer,
			ingestionTestDatabase(),
			makeAppConfigLayer({ fileStorage: { localTempDir: tmpdir() } }),
			BunFileSystem.layer,
			makeDefinitionRepositoryTestLayer(),
			Layer.succeed(WorkflowInstance, instance),
			makeWorkflowEngineTestLayer({ activityExecute: executeTestActivity }),
			makeImportsRepositoryTestLayer({
				listBatches: () => Effect.succeed([]),
				getIngestionRunControl: () => Effect.sync(() => run),
				startIngestion: () =>
					Effect.sync(() => {
						if (cancelAtStart) {
							run = { ...run, status: "cancelling" };
						}
						return false;
					}),
			}),
			Layer.mock(IngestionExecution)({
				cleanup: () => Effect.void,
				prepareSettlement: (input) => Effect.succeed(input.status),
				finishSettlement: (input) =>
					Effect.sync(() => {
						settlements.push(input.status);
						run = { ...run, status: input.status };
						return true;
					}),
			}),
			Layer.mock(IngestionCaptures)({ recover: () => Effect.void }),
			Layer.mock(ImportSourceStateStore)({
				load: () => Effect.succeed({ ...ingestionTestState, files }),
			}),
			Layer.mock(ExecutionFileStore)({ release: () => Effect.void }),
			Layer.mock(ScriptExecutionService)({
				executeWorkflow: (input) => {
					const call = Effect.sync(() => calls.push(input));
					if (failure === "suspend") {
						return call.pipe(Effect.andThen(Effect.interrupt));
					}
					if (failure === "source") {
						return call.pipe(
							Effect.andThen(
								Effect.fail(
									new SandboxRunError({ kind: "script-failure", message: "source failed" }),
								),
							),
						);
					}
					return call.pipe(Effect.as(null));
				},
			}),
		);
		yield* runProcessImportRunWorkflow(
			{ ...ingestionTestScope, command },
			ingestionTestScope.runId,
		).pipe(Effect.scoped, Effect.exit, Effect.provideContext(yield* Layer.build(dependencies)));
		return { run, calls, settlements };
	});

it.effect(
	"passes the accepted plan and the stored input files, then completes a sealed successful no-op",
	() =>
		Effect.gen(function* () {
			const result = yield* rootCase("running", true, "none");
			expect(result.calls).toEqual([
				objectContaining({
					scriptId: "script-1",
					executionId: "run-1-import",
					grants: { files, artifactOwnerExecutionId: "run-1-import" },
					subject: {
						type: "user",
						userId: ingestionTestScope.userId,
						importRunId: ingestionTestScope.runId,
					},
					input: objectContaining({
						sourcePayloadHandle: "source-payload",
						plan: { selection: {}, operation: "fixture" },
					}),
				}),
			]);
			expect(result.settlements).toEqual(["completed"]);
		}),
);
it.effect("does not treat a source return as proof of collection completion", () =>
	Effect.gen(function* () {
		expect((yield* rootCase("running", false, "none")).settlements).toEqual(["failed"]);
	}),
);
it.effect("settles cancellation before entering source work", () =>
	Effect.gen(function* () {
		const result = yield* rootCase("cancelling", false, "none");
		expect(result.calls).toEqual([]);
		expect(result.settlements).toEqual(["cancelled"]);
	}),
);
it.effect("fails an execution error but retains a suspended root for recovery", () =>
	Effect.gen(function* () {
		expect((yield* rootCase("running", false, "source")).settlements).toEqual(["failed"]);
		expect((yield* rootCase("running", false, "suspend")).settlements).toEqual([]);
	}),
);

it.effect("settles cancellation when it wins the start transition", () =>
	Effect.gen(function* () {
		const result = yield* rootCase("running", false, "none", true);
		expect(result.calls).toEqual([]);
		expect(result.settlements).toEqual(["cancelled"]);
	}),
);
