import type { LifecycleCommand } from "@ryot-io/contract/modules/automations/lifecycle";
import {
	INGESTION_CAPTURE_MAX_BYTES,
	type IngestionPlan,
	type IngestionScope,
} from "@ryot-io/contract/modules/imports/ingestion";
import { KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW } from "@ryot-io/contract/modules/plugins/execution";
import { AutomationExecutionId, type IntegrationId } from "@ryot-io/contract/schema/brands";
import {
	genericImportChunkSchema,
	preparedDeliverySchema,
	type receivedDeliverySchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";

import { principalLifecycleCommand } from "#modules/automations/lifecycle/command";
import { findRevisionScriptForSession } from "#modules/plugins/catalog/runtime-resolver";
import { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import { ScriptCalls } from "#modules/scripts/executions/calls";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import { makeActivity } from "#platform/workflow/scope";
import * as schema from "#schema/tables/combined";

import { IngestionCaptures } from "./capture-service";
import { GenericImportChunks } from "./generic-import-workflow";
import { ImportsRepository } from "./repository";
import type { ImportSourceState } from "./runtime/source-state";
import { ImportSourceStateStore } from "./runtime/source-state-store";
import { ImportRunError, toWorkflowError } from "./runtime/workflow-errors";

const DELIVERY_BYTES = 1024 * 1024;
const CAPTURE_ID = "application-0";
const ORDINAL = 64;

const operationResultSchema = Schema.Struct({ output: preparedDeliverySchema });

const PreparedDelivery = Schema.Struct({
	principal: ScriptExecutionPrincipal,
	...preparedDeliverySchema.fields.prepared.members[0].fields,
});

const encodeChunk = Schema.encodeEffect(Schema.fromJsonString(genericImportChunkSchema));

type DeliveryRun = {
	readonly scope: IngestionScope;
	readonly integrationId: IntegrationId;
	readonly receivedAt: LifecycleCommand["occurredAt"];
};

/**
 * Imports a delivery with one script call instead of its provider's workflow. The provider's `prepare` operation
 * answers what the delivery saves, or leaves it to the workflow when that needs more work.
 */
export class PreparedDeliveries extends Context.Service<PreparedDeliveries>()(
	"@ryot-io/kernel-backend/modules/imports/prepared-deliveries/PreparedDeliveries",
	{
		make: Effect.gen(function* () {
			const calls = yield* ScriptCalls;
			const database = yield* DatabaseSession;
			const captures = yield* IngestionCaptures;
			const scripts = yield* SandboxRepository;
			const chunks = yield* GenericImportChunks;
			const states = yield* ImportSourceStateStore;
			const repository = yield* ImportsRepository;
			const findRevisionScript = findRevisionScriptForSession(database);
			const findOperation = Effect.fnUntraced(function* (revisionId: string, provider: string) {
				const [revision] = yield* database.run((db) =>
					db
						.select({ providers: schema.pluginRevision.integrationProviders })
						.from(schema.pluginRevision)
						.where(eq(schema.pluginRevision.id, revisionId)),
				);
				const declared = revision?.providers.find(({ slug }) => slug === provider);
				return declared?.lot === "sink" && declared.prepare !== undefined
					? yield* findRevisionScript(revisionId, declared.prepare)
					: null;
			});
			const prepare = Effect.fn("PreparedDeliveries.prepare")(function* (
				input: DeliveryRun & {
					readonly plan: IngestionPlan;
					readonly state: Pick<ImportSourceState, "source" | "pluginRevision">;
				},
			) {
				const { plan, scope, state } = input;
				const operation = state.pluginRevision
					? yield* findOperation(state.pluginRevision.revisionId, state.source)
					: null;
				if (!operation || !state.pluginRevision) {
					return null;
				}
				const stored = yield* repository.getIntegrationInput(scope);
				if ((stored?.envelope?.payload?.byteSize ?? Infinity) > DELIVERY_BYTES) {
					return null;
				}
				const principal = yield* scripts.pinnedPrincipal(
					operation.id,
					{
						type: "user",
						userId: scope.userId,
						integrationRunId: scope.runId,
						integrationId: input.integrationId,
					},
					{ expectedRevision: state.pluginRevision },
				);
				if (!principal) {
					return null;
				}
				const { rawBody, contentType } = yield* states.loadEnvelope(scope);
				const result = yield* calls.run(
					{
						principal,
						lane: "background",
						contextBytes: DELIVERY_BYTES,
						executionId: `${scope.runId}-prepare`,
						input: {
							plan,
							rawBody,
							contentType,
							runId: scope.runId,
							receivedAt: input.receivedAt,
						} satisfies typeof receivedDeliverySchema.Type,
					},
					operationResultSchema,
				);
				if (result.error) {
					yield* Effect.logWarning("Delivery was left to its workflow", result.error);
					return null;
				}
				const { prepared } = result.output.output;
				return prepared && { principal, ...prepared };
			});
			const save = Effect.fnUntraced(function* (
				{ scope, receivedAt, integrationId }: DeliveryRun,
				artifactOwnerExecutionId: string,
				{ chunk, principal }: typeof PreparedDelivery.Type,
			) {
				const inputFingerprint = yield* makeActivity({
					error: ImportRunError,
					success: Schema.NonEmptyString,
					name: "capture-prepared-delivery",
					execute: Effect.gen(function* () {
						const { payload } = yield* captures.publish({
							scope,
							id: CAPTURE_ID,
							state: "sealed",
							ordinal: ORDINAL,
							phase: "application",
							checkpoint: { stage: "delivery" },
							maxBytes: INGESTION_CAPTURE_MAX_BYTES,
							bytes: new TextEncoder().encode(yield* encodeChunk(chunk)),
						});
						return payload
							? payload.checksum
							: yield* new ImportRunError({ message: "Prepared delivery was not captured" });
					}).pipe(Effect.mapError(toWorkflowError)),
				});
				yield* chunks.apply({
					integrationId,
					inputFingerprint,
					ordinal: ORDINAL,
					runId: scope.runId,
					userId: scope.userId,
					captureId: CAPTURE_ID,
					batchId: "delivery-0",
					artifactOwnerExecutionId,
					command: principalLifecycleCommand({
						principal,
						source: "import",
						lane: "background",
						occurredAt: receivedAt,
						importRunId: scope.runId,
						itemIdentity: KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW,
						executionId: AutomationExecutionId.make(scope.runId),
					}),
				});
			});
			/** Imports the delivery in its run's workflow, and answers its issues, or null when the workflow has to. */
			const run = Effect.fn("PreparedDeliveries.run")(function* (
				input: Parameters<typeof prepare>[0] & { readonly artifactOwnerExecutionId: string },
			) {
				const prepared = yield* makeActivity({
					error: ImportRunError,
					name: "prepare-delivery",
					success: Schema.NullOr(PreparedDelivery),
					execute: prepare(input).pipe(
						Effect.catchCause((cause) =>
							Effect.logWarning("Delivery was left to its workflow", cause).pipe(Effect.as(null)),
						),
					),
				});
				if (prepared === null) {
					return null;
				}
				const { items, failures } = prepared.chunk;
				if (items.length > 0 || failures.length > 0) {
					yield* save(input, input.artifactOwnerExecutionId, prepared);
				}
				yield* makeActivity({
					error: ImportRunError,
					name: "seal-prepared-delivery",
					execute: database
						.transaction(repository.sealCollection(input.scope))
						.pipe(Effect.mapError(toWorkflowError)),
				});
				return prepared.issues;
			});
			return { run };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
