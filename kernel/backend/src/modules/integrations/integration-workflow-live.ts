import { ImportRunFailureReason, ImportRunStatus } from "@ryot-io/contract/modules/imports/schemas";
import { IntegrationSnapshot } from "@ryot-io/contract/modules/integrations/schemas";
import { AutomationExecutionId, SignalSchemaSlug, UserId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { Message, unavailableMessage } from "@ryot-io/i18n/message";
import {
	genericImportWorkflowInputSchema,
	genericImportWorkflowResultSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import { ExecutionFileStore } from "@ryot-io/sandbox/host/execution-files";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { DateTime, Effect, Layer, Schema } from "effect";

import { makeKernelSignals } from "#modules/automations/kernel-signals";
import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { makeIngestionLifecycle } from "#modules/imports/ingestion-lifecycle";
import { IntegrationIngestion } from "#modules/imports/integration-ingestion";
import {
	IngestionExecutionLive,
	IntegrationIngestionLive,
	PreparedDeliveriesLive,
	SupersededDeliveriesLive,
} from "#modules/imports/layer";
import { PreparedDeliveries } from "#modules/imports/prepared-deliveries";
import { SOURCE_PAYLOAD_HANDLE } from "#modules/imports/runtime/source-state-store";
import { SupersededDeliveries } from "#modules/imports/superseded-deliveries";
import { admitWorkflow } from "#modules/mutations/workflow-dispatch";
import { SourceCatalog } from "#modules/plugins/catalog/sources";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { awaitCompletion } from "#platform/workflow/await-job";
import { implementWorkflow, makeActivity } from "#platform/workflow/scope";

import { toIntegrationWorkflowError } from "./failure-workflow";
import { ProcessIntegrationRunWorkflow } from "./integration-workflow";
import { IntegrationRunError, type IntegrationRunJobData } from "./jobs";
import { IntegrationsRepository } from "./repository";
import { finalizeIntegrationRun } from "./worker";

const IntegrationRecordSchema = Schema.Struct({
	...IntegrationSnapshot.fields,
	userId: UserId,
	sourceKey: Schema.NonEmptyString,
	pluginInstallationId: Schema.NullOr(Schema.String),
});

export const runIntegrationRunWorkflow = Effect.fn("ProcessIntegrationRunWorkflow")(
	function* (payload: IntegrationRunJobData, executionId: string) {
		const scope = { runId: payload.runId, userId: payload.userId };
		yield* admitWorkflow(payload.accountUserId);
		const ingestion = yield* IntegrationIngestion;
		const integrations = yield* IntegrationsRepository;
		const owner = `${executionId}-import`;
		const artifacts = yield* ExecutionFileStore;
		const release = artifacts.release(owner, owner);
		const initial = yield* ingestion.runControl(scope);
		if (!initial || ["expired", "cancelled"].includes(initial.status)) {
			yield* ingestion.cleanup(scope);
			yield* release;
			return;
		}
		if (["failed", "completed"].includes(initial.status)) {
			yield* ingestion.cleanup(scope);
			yield* release;
		}
		if (initial.status === "blocked") {
			return;
		}
		const lifecycle = makeIngestionLifecycle({
			scope,
			release,
			failureMessage: "integration ingestion failed",
			reconcile: (batch) => ingestion.reconcile(scope, batch),
			confirm: ingestion.confirmBatches(scope).pipe(
				Effect.as(true),
				Effect.catchTag("IntegrationConfirmationError", () => Effect.succeed(false)),
			),
		});
		yield* lifecycle.settleOnInterrupt;
		if (yield* lifecycle.settleIfCancelling(initial.status)) {
			return;
		}
		const integration = yield* makeActivity({
			name: "load-integration",
			error: IntegrationRunError,
			success: Schema.NullOr(IntegrationRecordSchema),
			execute: integrations
				.getForUser({ userId: payload.userId, integrationId: payload.integrationId })
				.pipe(Effect.mapError(toIntegrationWorkflowError)),
		});
		if (!integration) {
			yield* makeActivity({
				success: Schema.Boolean,
				error: IntegrationRunError,
				name: "cancel-integration-run",
				execute: ingestion.cancel(scope).pipe(Effect.mapError(toIntegrationWorkflowError)),
			});
			yield* lifecycle.settle("cancelled");
			return;
		}
		const command = rootLifecycleCommand({
			lane: "background",
			source: "integration",
			importRunId: payload.runId,
			integrationId: integration.id,
			accountUserId: payload.accountUserId,
			occurredAt: IsoUtcString.make(initial.acceptedAt),
			executionId: AutomationExecutionId.make(executionId),
			initiator: { id: integration.id, kind: "integration" },
			itemIdentity: stableStringify(["integration-run", payload.runId]),
		});
		const process = Effect.gen(function* () {
			for (let attempt = 0; ; attempt++) {
				const started = yield* makeActivity({
					success: Schema.Boolean,
					error: IntegrationRunError,
					name: `start-integration-ingestion:${attempt}`,
					execute: ingestion
						.start({ scope, integrationId: integration.id, startedAt: yield* DateTime.nowAsDate })
						.pipe(Effect.mapError(toIntegrationWorkflowError)),
				});
				if (started) {
					break;
				}
				const waiting = yield* makeActivity({
					error: IntegrationRunError,
					success: Schema.NullOr(ImportRunStatus),
					name: `integration-start-status:${attempt}`,
					execute: ingestion
						.runControl(scope)
						.pipe(
							Effect.mapBoth({
								onFailure: toIntegrationWorkflowError,
								onSuccess: (run) => run?.status ?? null,
							}),
						),
				});
				if (waiting !== "pending") {
					yield* lifecycle.settleIfCancelling(waiting ?? undefined);
					return yield* Effect.void;
				}
				yield* awaitCompletion(`integration-turn:${attempt}`, (target) =>
					ingestion.awaitTurn({ scope, target, integrationId: integration.id }),
				);
			}
			const run = yield* ingestion.runControl(scope);
			if (run?.status !== "running") {
				yield* lifecycle.settleIfCancelling(run?.status);
				return yield* Effect.void;
			}
			yield* makeActivity({
				success: Schema.Finite,
				error: IntegrationRunError,
				name: "drop-superseded-deliveries",
				execute: Effect.flatMap(SupersededDeliveries, (deliveries) =>
					deliveries.drop(scope, integration.id),
				).pipe(
					Effect.catchCause((cause) =>
						Effect.logWarning("superseded deliveries were kept", cause).pipe(Effect.as(0)),
					),
				),
			});
			const state = yield* ingestion.recoverInput(scope);
			const importWithWorkflow = Effect.gen(function* () {
				const sandbox = yield* ScriptExecutionService;
				const input = yield* Schema.encodeUnknownEffect(genericImportWorkflowInputSchema)({
					command,
					plan: run.plan,
					source: run.source,
					runId: payload.runId,
					sourcePayloadHandle: SOURCE_PAYLOAD_HANDLE,
				}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(JsonValue)));
				const result = yield* sandbox
					.executeWorkflow({
						input,
						lane: "background",
						executionId: owner,
						scriptId: state.workflowScriptId,
						grants: { files: state.files, artifactOwnerExecutionId: owner },
						...(state.pluginRevision ? { pluginRevision: state.pluginRevision } : {}),
						subject: {
							type: "user",
							userId: payload.userId,
							integrationId: integration.id,
							integrationRunId: payload.runId,
						},
					})
					.pipe(Effect.flatMap(Schema.decodeUnknownEffect(genericImportWorkflowResultSchema)));
				return result.issues;
			});
			const prepared = run.plan
				? yield* (yield* PreparedDeliveries).run({
						scope,
						state,
						plan: run.plan,
						integrationId: integration.id,
						receivedAt: command.occurredAt,
						artifactOwnerExecutionId: owner,
					})
				: null;
			const issues = prepared ?? (yield* importWithWorkflow);
			const sourceIssue = issues.find(
				(issue) => issue.severity === "error" && issue.attribution === null,
			);
			if (sourceIssue) {
				const reason = yield* Schema.decodeUnknownEffect(ImportRunFailureReason)({
					code: sourceIssue.reason.code,
				});
				yield* makeActivity({
					success: Schema.Boolean,
					error: IntegrationRunError,
					name: "record-source-issue",
					execute: ingestion
						.recordSourceIssue(scope, sourceIssue)
						.pipe(Effect.mapError(toIntegrationWorkflowError)),
				});
				yield* lifecycle.finish("failed", reason);
				return yield* Effect.void;
			}
			yield* lifecycle.finish("completed");
			return yield* Effect.void;
		});
		if (!["failed", "completed"].includes(initial.status)) {
			yield* lifecycle.settleOnFailure(process);
		}
		const status = yield* makeActivity({
			error: IntegrationRunError,
			name: "integration-terminal-status",
			success: Schema.NullOr(ImportRunStatus),
			execute: ingestion
				.runControl(scope)
				.pipe(
					Effect.mapBoth({
						onFailure: toIntegrationWorkflowError,
						onSuccess: (run) => run?.status ?? null,
					}),
				),
		});
		if (status !== "completed" && status !== "failed") {
			return;
		}
		const disabled = yield* makeActivity({
			success: Schema.Boolean,
			error: IntegrationRunError,
			name: "finalize-integration-run",
			execute: finalizeIntegrationRun(integration, payload.runId).pipe(
				Effect.mapError(toIntegrationWorkflowError),
			),
		});
		if (disabled) {
			const providerName = yield* makeActivity({
				success: Message,
				error: IntegrationRunError,
				name: "integration-provider-name",
				execute: Effect.flatMap(SourceCatalog, (catalog) =>
					catalog.findIntegrationName(
						payload.userId,
						integration.provider,
						integration.pluginInstallationId,
					),
				).pipe(
					Effect.mapBoth({
						onFailure: toIntegrationWorkflowError,
						onSuccess: (name) => name ?? unavailableMessage,
					}),
				),
			});
			yield* makeActivity({
				success: Schema.Void,
				error: IntegrationRunError,
				name: "integration-disabled-signal",
				execute: Effect.flatMap(makeKernelSignals, (kernelSignals) =>
					kernelSignals.commit({
						command,
						userId: payload.userId,
						properties: { providerName, integrationId: integration.id },
						reference: {
							owner: { kind: "kernel" },
							slug: SignalSchemaSlug.make("integration.disabled"),
						},
					}),
				).pipe(Effect.mapError(toIntegrationWorkflowError)),
			});
		}
	},
	(effect, _payload, executionId) =>
		Effect.annotateLogs(effect, { executionId, workflow: "ProcessIntegrationRunWorkflow" }).pipe(
			Effect.mapError(toIntegrationWorkflowError),
		),
);

export const IntegrationWorkflowDefinitionsLive = implementWorkflow(
	ProcessIntegrationRunWorkflow,
	runIntegrationRunWorkflow,
).pipe(
	Layer.provide(
		Layer.mergeAll(
			IntegrationIngestionLive,
			IngestionExecutionLive,
			PreparedDeliveriesLive,
			SupersededDeliveriesLive,
			SourceCatalog.layer,
		),
	),
);
