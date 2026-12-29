import type { IngestionScope } from "@ryot-io/contract/modules/imports/ingestion";
import type { IntegrationId } from "@ryot-io/contract/schema/brands";
import {
	supersededDeliveriesSchema,
	type waitingDeliveriesSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import { and, eq } from "drizzle-orm";
import { Array as Arr, Context, Effect, Layer, Schema } from "effect";

import { findRevisionScriptForSession } from "#modules/plugins/catalog/runtime-resolver";
import { ScriptCalls } from "#modules/scripts/executions/calls";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";

import { IngestionExecution } from "./execution-service";
import { ImportsRepository } from "./repository";
import { ImportSourceStateStore } from "./runtime/source-state-store";

const operationResultSchema = Schema.Struct({ output: supersededDeliveriesSchema });

const DELIVERY_BYTES = 64 * 1024;
const DELIVERIES_BYTES = 1024 * 1024;

/**
 * Drops waiting deliveries that later ones leave nothing to import from, so an integration whose
 * source sends faster than its deliveries are imported catches up. The provider's `supersede`
 * operation decides which those are.
 */
export class SupersededDeliveries extends Context.Service<SupersededDeliveries>()(
	"@ryot-io/kernel-backend/modules/imports/superseded-deliveries/SupersededDeliveries",
	{
		make: Effect.gen(function* () {
			const calls = yield* ScriptCalls;
			const database = yield* DatabaseSession;
			const scripts = yield* SandboxRepository;
			const execution = yield* IngestionExecution;
			const states = yield* ImportSourceStateStore;
			const repository = yield* ImportsRepository;
			const findRevisionScript = findRevisionScriptForSession(database);
			/** Reads the active revision, so an updated rule also applies to deliveries pinned before it. */
			const findOperation = Effect.fnUntraced(function* (
				userId: IngestionScope["userId"],
				integrationId: IntegrationId,
			) {
				const [active] = yield* database.run((db) =>
					db
						.select({
							revisionId: schema.pluginRevision.id,
							provider: schema.integration.provider,
							providers: schema.pluginRevision.integrationProviders,
						})
						.from(schema.integration)
						.innerJoin(
							schema.pluginInstallation,
							eq(schema.pluginInstallation.id, schema.integration.pluginInstallationId),
						)
						.innerJoin(schema.plugin, eq(schema.plugin.id, schema.pluginInstallation.pluginId))
						.innerJoin(
							schema.pluginRevision,
							eq(schema.pluginRevision.id, schema.plugin.activeRevisionId),
						)
						.where(
							and(eq(schema.integration.id, integrationId), eq(schema.integration.userId, userId)),
						),
				);
				const declared = active?.providers.find(({ slug }) => slug === active.provider);
				return active && declared?.lot === "sink" && declared.supersede !== undefined
					? yield* findRevisionScript(active.revisionId, declared.supersede)
					: null;
			});
			/**
			 * Reads the waiting deliveries that fit one call, up to the first that can't be shown: a rule that
			 * compares neighbours must not see two that aren't. An encrypted envelope is a third larger than the
			 * delivery in it, which covers the call's own fields.
			 */
			const readWaiting = Effect.fnUntraced(function* (input: {
				integrationId: IntegrationId;
				userId: IngestionScope["userId"];
			}) {
				const waiting = yield* repository.listWaitingDeliveries(input);
				let bytes = 0;
				const fitting = Arr.takeWhile(
					waiting,
					({ byteSize }) =>
						byteSize !== null &&
						byteSize <= DELIVERY_BYTES &&
						(bytes += byteSize) <= DELIVERIES_BYTES,
				);
				if (fitting.length < 2) {
					return [];
				}
				const runIds = fitting.map(({ runId }) => runId);
				const loaded = yield* states.loadWaiting({ runIds, userId: input.userId });
				const deliveries = runIds.map((id) => {
					const delivery = loaded.get(id);
					const integration = delivery?.state.executionSettings.integration;
					return delivery && integration
						? {
								id,
								rawBody: delivery.envelope.rawBody,
								contentType: delivery.envelope.contentType,
								minimumProgress: integration.minimumProgress,
								maximumProgress: integration.maximumProgress,
							}
						: null;
				});
				return Arr.takeWhile(deliveries, (delivery) => delivery !== null);
			});
			/** Drops what the deliveries behind `scope`, whose turn it is, supersede. */
			const drop = Effect.fn("SupersededDeliveries.drop")(function* (
				scope: IngestionScope,
				integrationId: IntegrationId,
			) {
				const { userId } = scope;
				const operation = yield* findOperation(userId, integrationId);
				if (!operation) {
					return 0;
				}
				const deliveries = yield* readWaiting({ userId, integrationId });
				if (deliveries.length < 2) {
					return 0;
				}
				const principal = yield* scripts.pinnedPrincipal(operation.id, {
					userId,
					type: "user",
					integrationId,
				});
				if (!principal) {
					return 0;
				}
				const result = yield* calls.run(
					{
						principal,
						lane: "background",
						contextBytes: DELIVERIES_BYTES,
						executionId: `${scope.runId}-supersede`,
						input: { deliveries } satisfies typeof waitingDeliveriesSchema.Type,
					},
					operationResultSchema,
				);
				if (result.error) {
					yield* Effect.logWarning("Superseded deliveries script failed", result.error);
					return 0;
				}
				const superseded = new Set(result.output.output.superseded);
				const runIds = deliveries.flatMap(({ id }) => (superseded.has(id) ? [id] : []));
				return runIds.length === 0
					? 0
					: yield* execution.discardWaiting({
							runIds,
							userId,
							integrationId,
							shown: deliveries.map(({ id }) => id),
						});
			});
			return { drop };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
