import { expect } from "bun:test";

import { SandboxRunError } from "@ryot-io/contract/errors";
import type { IngestionIssue, IngestionRun } from "@ryot-io/contract/modules/imports/ingestion";
import type { ImportRunFailureReason } from "@ryot-io/contract/modules/imports/schemas";
import { ImportRunId, IntegrationId } from "@ryot-io/contract/schema/brands";
import { unavailableMessage } from "@ryot-io/i18n/message";
import { ExecutionFileStore } from "@ryot-io/sandbox/host/execution-files";
import { it } from "@ryot-io/testing/effect-test";
import { objectContaining } from "@ryot-io/testing/matchers";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Deferred, Effect, Exit, Fiber, Layer, Logger, Option, References } from "effect";
import { TestClock } from "effect/testing";
import type { Workflow } from "effect/workflow";
import { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import { fakeCommit } from "#modules/changes/change-sets.test-support";
import { kernelWriter } from "#modules/changes/changes";
import { emptyCommitResult } from "#modules/changes/receipts";
import { ChangeSets } from "#modules/changes/service";
import { makeDefinitionRepositoryTestLayer } from "#modules/definitions/repository.test-support";
import { IngestionCaptures } from "#modules/imports/capture-service";
import { IngestionExecution } from "#modules/imports/execution-service";
import {
	ingestionTestRun,
	ingestionTestScope,
	ingestionTestState,
} from "#modules/imports/ingestion.test-support";
import {
	IntegrationConfirmationError,
	IntegrationIngestion,
} from "#modules/imports/integration-ingestion";
import { PreparedDeliveries } from "#modules/imports/prepared-deliveries";
import { makeImportsRepositoryTestLayer } from "#modules/imports/repository.test-support";
import { SupersededDeliveries } from "#modules/imports/superseded-deliveries";
import { mutationAdmissionTestLayer } from "#modules/mutations/admission.test-support";
import { SourceCatalog } from "#modules/plugins/catalog/sources";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { ActivityBody } from "#platform/workflow/scope";
import { makeWorkflowEngine, workflowAccountsTestLayer } from "#testing/effect";
import { executeTestActivity } from "#testing/workflow-engine.test-support";

import { ProcessIntegrationRunWorkflow } from "./integration-workflow";
import { runIntegrationRunWorkflow } from "./integration-workflow-live";
import { IntegrationsRepository } from "./repository";
import { IntegrationsService } from "./service";
import { makeIntegration, makeRun } from "./test-support";

const integrationId = IntegrationId.make("integration-1");
const rootPayload = { ...ingestionTestScope, integrationId };

const rootCase = (
	status: IngestionRun["status"],
	failure: "none" | "source" | "suspend" = "none",
	options: {
		disables?: true;
		runId?: ImportRunId;
		settle?: () => void;
		engine?: WorkflowEngine["Service"];
		issues?: readonly IngestionIssue[];
		execute?: Effect.Effect<void, SandboxRunError>;
		drop?: SupersededDeliveries["Service"]["drop"];
		prepare?: PreparedDeliveries["Service"]["run"];
		start?: (runId: ImportRunId) => Effect.Effect<boolean>;
		awaitTurn?: IntegrationIngestion["Service"]["awaitTurn"];
		beforeSettle?: () => Effect.Effect<void, IntegrationConfirmationError>;
	} = {},
) =>
	Effect.gen(function* () {
		const payload = {
			...ingestionTestScope,
			integrationId,
			accountUserId: ingestionTestScope.userId,
			runId: options.runId ?? ingestionTestScope.runId,
		};
		let run = ingestionTestRun({ status, integrationId, collectionSealed: true });
		const executions: unknown[] = [];
		const settlements: string[] = [];
		const reasons: Array<undefined | ImportRunFailureReason> = [];
		const issues: IngestionIssue[] = [];
		const finished: unknown[] = [];
		const commits: unknown[] = [];
		const logged: string[] = [];
		const instance = WorkflowInstance.initial(ProcessIntegrationRunWorkflow, payload.runId);
		instance.suspended = failure === "suspend";
		const dependencies = Layer.mergeAll(
			makeDefinitionRepositoryTestLayer(),
			Layer.mock(SourceCatalog)({ findIntegrationName: () => Effect.succeed(null) }),
			Layer.mock(IngestionCaptures)({}),
			Layer.mock(SupersededDeliveries)({ drop: options.drop ?? (() => Effect.succeed(0)) }),
			Layer.mock(PreparedDeliveries)({ run: options.prepare ?? (() => Effect.succeed(null)) }),
			mutationAdmissionTestLayer,
			workflowAccountsTestLayer,
			Layer.succeed(WorkflowInstance, instance),
			Layer.succeed(
				WorkflowEngine,
				options.engine ?? makeWorkflowEngine({ activityExecute: executeTestActivity }),
			),
			makeImportsRepositoryTestLayer(),
			Layer.mock(IngestionExecution)({
				prepareSettlement: (input) => Effect.succeed(input.status),
				finishSettlement: (input) =>
					Effect.sync(() => {
						settlements.push(input.status);
						reasons.push(input.failureReason);
						run = { ...run, status: input.status };
						options.settle?.();
						return true;
					}),
			}),
			Layer.mock(IntegrationIngestion)({
				cleanup: () => Effect.void,
				runControl: () => Effect.sync(() => run),
				awaitTurn: options.awaitTurn ?? (() => Effect.void),
				recoverInput: () => Effect.succeed(ingestionTestState),
				confirmBatches: () => options.beforeSettle?.() ?? Effect.void,
				recordSourceIssue: (_scope, issue) =>
					Effect.sync(() => {
						issues.push(issue);
						return true;
					}),
				findRun: () =>
					Effect.sync(() => ({
						...makeRun(run.status === "failed" ? "failed" : "completed"),
						status: run.status,
						finishedAt: "2026-06-17T12:00:00.000Z",
					})),
				start: () =>
					(options.start ? options.start(payload.runId) : Effect.succeed(true)).pipe(
						Effect.tap((started) =>
							Effect.sync(() => {
								if (started) {
									run = { ...run, status: "running" };
								}
							}),
						),
					),
			}),
			Layer.mock(IntegrationsRepository)({
				getForUser: () =>
					Effect.succeed(makeIntegration({ id: integrationId, userId: payload.userId })),
				listRecentHealthStatuses: () =>
					Effect.succeed(
						options.disables ? Array.from({ length: 5 }, () => ({ status: "failed" })) : [],
					),
			}),
			Layer.mock(IntegrationsService)({
				disableIfEnabled: () => Effect.succeed(options.disables === true),
				recordRunFinished: (input) =>
					Effect.sync(() => {
						finished.push(input);
					}),
			}),
			Layer.mock(ChangeSets)({
				commit: fakeCommit(({ changes, command, options: commitOptions }) =>
					Effect.gen(function* () {
						commits.push({
							changes,
							command,
							options: commitOptions,
							inActivity: yield* ActivityBody,
						});
						return emptyCommitResult;
					}),
				),
			}),
			Layer.mock(ExecutionFileStore)({ release: () => Effect.void }),
			Layer.mock(ScriptExecutionService)({
				executeWorkflow: (input) =>
					Effect.sync(() => {
						executions.push(input);
					}).pipe(
						Effect.andThen(options.execute ?? Effect.void),
						Effect.andThen(() => {
							if (failure === "suspend") {
								return Effect.interrupt;
							}
							if (failure === "source") {
								return Effect.fail(
									new SandboxRunError({ kind: "script-failure", message: "source failed" }),
								);
							}
							return Effect.succeed({ summary: [], issues: options.issues ?? [] });
						}),
					),
			}),
		);
		yield* runIntegrationRunWorkflow(payload, payload.runId).pipe(
			Effect.scoped,
			Effect.exit,
			Effect.provideContext(yield* Layer.build(dependencies)),
			Effect.provideService(References.MinimumLogLevel, "Trace"),
			Effect.provideService(
				Logger.CurrentLoggers,
				new Set([Logger.make<unknown, void>(({ logLevel }) => void logged.push(logLevel))]),
			),
		);
		return { logged, issues, commits, reasons, finished, executions, settlements };
	});

it.effect(
	"runs retained executable state and settles a successful no-op at the integration root",
	() =>
		Effect.gen(function* () {
			const result = yield* rootCase("pending");
			expect(result.executions).toEqual([
				objectContaining({
					lane: "background",
					executionId: `${rootPayload.runId}-import`,
					scriptId: ingestionTestState.workflowScriptId,
					pluginRevision: ingestionTestState.pluginRevision,
					grants: { files: {}, artifactOwnerExecutionId: `${rootPayload.runId}-import` },
					input: objectContaining({
						sourcePayloadHandle: "source-payload",
						plan: { selection: {}, operation: "fixture" },
					}),
				}),
			]);
			expect(result.settlements).toEqual(["completed"]);
			expect(result.finished).toHaveLength(1);
		}),
);

it.effect("drops superseded deliveries once its turn starts, and imports even if that fails", () =>
	Effect.gen(function* () {
		const dropped: unknown[] = [];
		const drop: SupersededDeliveries["Service"]["drop"] = (scope, integration) =>
			Effect.sync(() => {
				dropped.push({ integration, runId: scope.runId });
			}).pipe(Effect.andThen(Effect.die("operation unavailable")));
		expect((yield* rootCase("pending", "none", { drop })).settlements).toEqual(["completed"]);
		expect(dropped).toEqual([{ runId: rootPayload.runId, integration: integrationId }]);
		yield* rootCase("pending", "none", { drop, start: () => Effect.succeed(false) });
		yield* rootCase("cancelling", "none", { drop });
		expect(dropped).toHaveLength(1);
	}),
);

it.effect("imports a prepared delivery without its workflow, with the same outcome", () =>
	Effect.gen(function* () {
		const issue: IngestionIssue = {
			severity: "error",
			attribution: null,
			operationId: null,
			id: "source-failure",
			recordKind: "source",
			reason: { key: null, code: "input-transformation-failed" },
		};
		const saved = yield* rootCase("pending", "none", { prepare: () => Effect.succeed([]) });
		expect(saved.executions).toEqual([]);
		expect(saved.settlements).toEqual(["completed"]);
		expect(saved.finished).toHaveLength(1);
		const unreadable = yield* rootCase("pending", "none", {
			prepare: () => Effect.succeed([issue]),
		});
		expect(unreadable.executions).toEqual([]);
		expect(unreadable.settlements).toEqual(["failed"]);
		expect(unreadable.issues).toEqual([issue]);
	}),
);

it.effect("settles cancellation before source execution", () =>
	Effect.gen(function* () {
		const result = yield* rootCase("cancelling");
		expect(result.executions).toEqual([]);
		expect(result.settlements).toEqual(["cancelled"]);
		expect(result.finished).toEqual([]);
	}),
);

it.effect("does not execute blocked or expired deliveries or contribute to health", () =>
	Effect.gen(function* () {
		for (const status of ["blocked", "expired", "cancelled"] as const) {
			const result = yield* rootCase(status);
			expect(result.executions).toEqual([]);
			expect(result.settlements).toEqual([]);
			expect(result.finished).toEqual([]);
		}
	}),
);

it.effect("recovers health finalization after settlement without replaying the source", () =>
	Effect.gen(function* () {
		const result = yield* rootCase("completed");
		expect(result.executions).toEqual([]);
		expect(result.settlements).toEqual([]);
		expect(result.finished).toHaveLength(1);
	}),
);

it.effect("logs a failure as an error only when the run cannot explain it to its owner", () =>
	Effect.gen(function* () {
		const reason = unavailableMessage;
		const explained = yield* rootCase("pending", "none", {
			execute: Effect.fail(
				new SandboxRunError({
					kind: "script-failure",
					message: "server is unreachable",
					data: { reason, code: "operation-rejected" },
				}),
			),
		});
		expect(explained.reasons).toEqual([{ detail: reason, code: "input-transformation-failed" }]);
		expect(explained.logged).toEqual(["Debug"]);
		const unexplained = yield* rootCase("pending", "source");
		expect(unexplained.reasons).toEqual([undefined]);
		expect(unexplained.logged).toEqual(["Error"]);
	}),
);

it.effect("fails source errors but preserves suspended work", () =>
	Effect.gen(function* () {
		expect((yield* rootCase("running", "source")).settlements).toEqual(["failed"]);
		expect((yield* rootCase("running", "suspend")).settlements).toEqual([]);
	}),
);

it.effect(
	"retains source-level failure reasons and keeps attributed record errors and warnings partial",
	() =>
		Effect.gen(function* () {
			const issue: IngestionIssue = {
				severity: "error",
				attribution: null,
				operationId: null,
				id: "source-failure",
				recordKind: "source",
				reason: { key: null, code: "input-transformation-failed" },
			};
			const failed = yield* rootCase("pending", "none", { issues: [issue] });
			expect(failed.settlements).toEqual(["failed"]);
			expect(failed.reasons).toEqual([{ code: "input-transformation-failed" }]);
			expect(failed.issues).toEqual([issue]);
			const partial = yield* rootCase("pending", "none", {
				issues: [
					{ ...issue, severity: "warning" },
					{
						...issue,
						attribution: { recordId: "record", sourceLabel: "row", sourceIdentifier: "id" },
					},
				],
			});
			expect(partial.settlements).toEqual(["completed"]);
			expect(partial.reasons).toEqual([undefined]);
		}),
);

it.effect(
	"retries the terminal owner after confirmation failure without recollecting or finishing health early",
	() =>
		Effect.gen(function* () {
			const failed = yield* Deferred.make<void>();
			let attempts = 0;
			const running = yield* rootCase("running", "none", {
				beforeSettle: () =>
					Effect.gen(function* () {
						attempts++;
						if (attempts === 1) {
							yield* Deferred.succeed(failed, undefined);
							return yield* new IntegrationConfirmationError({
								message: "Confirmation unavailable",
							});
						}
						return yield* Effect.void;
					}),
			}).pipe(Effect.forkChild);
			yield* Deferred.await(failed);
			yield* TestClock.adjust("1 second");
			const result = yield* Fiber.join(running);
			expect(attempts).toBe(2);
			expect(result.executions).toHaveLength(1);
			expect(result.settlements).toEqual(["completed"]);
			expect(result.finished).toHaveLength(1);
		}),
);

const turnEngine = (journal?: Map<string, Workflow.Result<unknown, unknown>>) => {
	const turns = new Set<string>();
	return {
		pass: (deferredName: string) => {
			turns.add(deferredName);
		},
		engine: makeWorkflowEngine({
			deferredResult: ({ name }) =>
				Effect.sync(() => (turns.has(name) ? Option.some(Exit.void) : Option.none())),
			activityExecute: (activity, attempt) => {
				const recorded = journal?.get(activity.name);
				return recorded
					? Effect.succeed(recorded)
					: executeTestActivity(activity, attempt).pipe(
							Effect.tap((result) => Effect.sync(() => journal?.set(activity.name, result))),
						);
			},
		}),
	};
};

it.effect(
	"holds competing sink execution through application and releases a failed delivery before the next starts",
	() =>
		Effect.gen(function* () {
			const entered = yield* Deferred.make<void>();
			const release = yield* Deferred.make<void>();
			const waiting = yield* Deferred.make<void>();
			const ended = yield* Deferred.make<void>();
			let owner: null | ImportRunId = null;
			let executions = 0;
			const start = (runId: ImportRunId) =>
				Effect.sync(() => {
					owner ??= runId;
					return owner === runId;
				});
			const first = yield* rootCase("pending", "source", {
				start,
				settle: () => {
					owner = null;
				},
				runId: ImportRunId.make("competing-first"),
				execute: Effect.sync(() => {
					executions++;
				}).pipe(
					Effect.andThen(Deferred.succeed(entered, undefined)),
					Effect.andThen(Deferred.await(release)),
				),
			}).pipe(Effect.forkChild);
			yield* Deferred.await(entered);
			const turns = turnEngine();
			const second = yield* rootCase("pending", "none", {
				start,
				engine: turns.engine,
				runId: ImportRunId.make("competing-second"),
				execute: Effect.sync(() => {
					executions++;
				}),
				awaitTurn: ({ target }) =>
					Deferred.succeed(waiting, undefined).pipe(
						Effect.andThen(Deferred.await(ended)),
						Effect.andThen(Effect.sync(() => turns.pass(target.deferredName))),
					),
			}).pipe(Effect.forkChild);
			yield* Deferred.await(waiting);
			expect(executions).toBe(1);
			yield* Deferred.succeed(release, undefined);
			const failed = yield* Fiber.join(first);
			expect(failed.settlements).toEqual(["failed"]);
			expect(failed.finished).toEqual([]);
			yield* Deferred.succeed(ended, undefined);
			const completed = yield* Fiber.join(second);
			expect(completed.settlements).toEqual(["completed"]);
			expect(completed.finished).toHaveLength(1);
			expect(executions).toBe(2);
		}),
);

it.effect(
	"replays a delivery that waited for a competing one from its recorded wait instead of abandoning its run",
	() =>
		Effect.gen(function* () {
			const { pass, engine } = turnEngine(new Map());
			let starts = 0;
			const waited = yield* rootCase("pending", "suspend", {
				engine,
				start: () => Effect.sync(() => ++starts > 1),
				awaitTurn: ({ target }) => Effect.sync(() => pass(target.deferredName)),
			});
			expect(waited.executions).toHaveLength(1);
			const replayed = yield* rootCase("running", "none", { engine });
			expect(replayed.executions).toHaveLength(1);
			expect(replayed.settlements).toEqual(["completed"]);
			expect(replayed.finished).toHaveLength(1);
		}),
);

it.effect(
	"commits the integration.disabled signal through ChangeSets in an activity when the run disables the integration",
	() =>
		Effect.gen(function* () {
			const result = yield* rootCase("running", "source", { disables: true });
			expect(result.settlements).toEqual(["failed"]);
			expect(result.commits).toEqual([
				{
					inActivity: true,
					options: { writer: kernelWriter(rootPayload.userId, { kind: "kernel" }) },
					command: objectContaining({
						writeContext: null,
						itemIdentity: stableStringify(["integration-run", rootPayload.runId]),
					}),
					changes: {
						signals: [
							{
								discriminator: "kernel",
								schemaSlug: "integration.disabled",
								properties: { integrationId, providerName: unavailableMessage },
							},
						],
					},
				},
			]);
			expect((yield* rootCase("running", "source")).commits).toEqual([]);
		}),
);
