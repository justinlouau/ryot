import { expect } from "bun:test";

import type { ImportRunFailureReason } from "@ryot-io/contract/modules/imports/schemas";
import { ImportRunId, IntegrationId, UserId } from "@ryot-io/contract/schema/brands";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { assert } from "@ryot-io/testing/assert";
import { layer } from "@ryot-io/testing/effect-test";
import { eq, sql } from "drizzle-orm";
import { DateTime, Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";

import { IngestionCaptures } from "#modules/imports/capture-service";
import { IngestionExecution } from "#modules/imports/execution-service";
import { IntegrationIngestion } from "#modules/imports/integration-ingestion";
import { ImportsRepository } from "#modules/imports/repository";
import type { IngestionRecoveryCursor } from "#modules/imports/runtime/recovery-cursor";
import { ImportSourceStateStore } from "#modules/imports/runtime/source-state-store";
import { ImportWorkflowPinning } from "#modules/imports/workflow-pinning";
import { IngestionReadinessService } from "#modules/plugins/catalog/readiness-service";
import { PluginUserSettingsReader } from "#modules/plugins/preferences/user-settings-reader";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { deferredCompletionsTestLayer, uncountedUsageLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { makeIntegration } from "./test-support";

layer(
	IntegrationIngestion.layer.pipe(
		Layer.provideMerge(
			Layer.mergeAll(
				Layer.mock(IngestionCaptures)({}),
				Layer.mock(IngestionExecution)({}),
				Layer.mock(ImportSourceStateStore)({}),
				Layer.mock(ImportWorkflowPinning)({}),
				Layer.mock(IngestionReadinessService)({}),
				Layer.mock(PluginUserSettingsReader)({}),
				Layer.mock(ScriptExecutionService)({}),
				ImportsRepository.layer,
				uncountedUsageLayer,
				deferredCompletionsTestLayer,
			),
		),
		Layer.provideMerge(isolatedDatabaseLayer("integration_recovery")),
	),
)((test) => {
	test.effect(
		"commits rejected deliveries as terminal before shared workers can recover them",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const ingestion = yield* IntegrationIngestion;
				const integration = makeIntegration({
					provider: "data-json",
					pluginInstallationId: null,
					userId: UserId.make("rejected-user"),
					id: IntegrationId.make("rejected-integration"),
				});
				yield* database.run((db) =>
					db
						.insert(tables.user)
						.values({ name: "Rejected", id: integration.userId, email: "rejected@example.test" }),
				);
				yield* database.run((db) =>
					db
						.insert(tables.integration)
						.values({
							lot: "sink",
							id: integration.id,
							providerSpecifics: {},
							userId: integration.userId,
							clientProviderSpecifics: {},
							webhookToken: "rejected-token",
							provider: integration.provider,
							extraSettings: { disableOnContinuousErrors: false },
						}),
				);
				for (const failureReason of [
					{ code: "integration-disabled" },
					{ code: "integrations-disabled" },
					{ entitlement: "pro", code: "entitlement-required" },
				] satisfies ImportRunFailureReason[]) {
					const scope = yield* ingestion.admitDelivery(
						integration,
						{ rawBody: "{}", contentType: "application/json" },
						failureReason,
					);
					expect(
						yield* repository.getRunById({ runId: scope.runId, userId: scope.userId }),
					).toMatchObject({ failureReason, startedAt: null, status: "failed" });
					expect(yield* ingestion.inputReady(scope)).toBe(false);
					expect(yield* ingestion.release(scope, integration)).toBe(false);
				}
				expect(
					(yield* ingestion.recoverable({ after: null, before: "2030-01-01T00:00:00.000Z" })).runs,
				).toEqual([]);
			}),
	);
	test.effect("keeps deliveries that arrive together while the account is being changed", () =>
		Effect.scoped(
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const ingestion = yield* IntegrationIngestion;
				const userId = UserId.make("together-user");
				const integration = makeIntegration({
					userId,
					provider: "data-json",
					pluginInstallationId: null,
					id: IntegrationId.make("together-integration"),
				});
				yield* database.run((db) =>
					db
						.insert(tables.user)
						.values({ id: userId, name: "Before", email: "together@example.test" }),
				);
				yield* database.run((db) =>
					db
						.insert(tables.integration)
						.values({
							userId,
							lot: "sink",
							id: integration.id,
							providerSpecifics: {},
							clientProviderSpecifics: {},
							webhookToken: "together-token",
							provider: integration.provider,
							extraSettings: { disableOnContinuousErrors: false },
						}),
				);
				const deliveries = yield* Deferred.make<void>();
				const locked = yield* Deferred.make<void>();
				const change = yield* Effect.forkScoped(
					database.transaction(
						Effect.gen(function* () {
							yield* database.acquireUserWriteLock(userId);
							yield* Deferred.succeed(locked, undefined);
							yield* Deferred.await(deliveries);
							yield* database.run((db) =>
								db.update(tables.user).set({ name: "After" }).where(eq(tables.user.id, userId)),
							);
						}),
					),
				);
				yield* Deferred.await(locked);
				const admitted = yield* Effect.forkScoped(
					Effect.forEach(
						["1", "2", "3"],
						(rawBody) =>
							ingestion.admitDelivery(
								integration,
								{ rawBody, contentType: "application/json" },
								{ code: "integration-disabled" },
							),
						{ concurrency: "unbounded" },
					),
				);
				yield* database
					.run((db) =>
						db.execute<{ waiting: number }>(
							sql`select count(*)::int as waiting from pg_locks
								where locktype = 'advisory' and not granted
								and database = (select oid from pg_database where datname = current_database())`,
							"objects",
						),
					)
					.pipe(Effect.repeat({ until: ([row]) => row?.waiting === 3 }));
				yield* Deferred.succeed(deliveries, undefined);
				yield* Fiber.join(change);
				expect(new Set((yield* Fiber.join(admitted)).map(({ runId }) => runId)).size).toBe(3);
			}),
		),
	);
	test.effect(
		"keyset recovery crosses an unreleasable first page and excludes owners after the cutoff",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const ingestion = yield* IntegrationIngestion;
				const userId = UserId.make("recovery-user");
				const integrationId = IntegrationId.make("recovery-integration");
				const before = "2026-10-03T12:00:00.000Z";
				const date = DateTime.toDateUtc(DateTime.makeUnsafe(before));
				yield* database.run((db) =>
					db
						.insert(tables.user)
						.values({ id: userId, name: "Recovery", email: "recovery@example.test" }),
				);
				yield* database.run((db) =>
					db
						.insert(tables.integration)
						.values({
							userId,
							lot: "sink",
							id: integrationId,
							provider: "data-json",
							providerSpecifics: {},
							clientProviderSpecifics: {},
							webhookToken: "recovery-token",
							extraSettings: { disableOnContinuousErrors: false },
						}),
				);
				const owners = [];
				for (let index = 0; index < 108; index++) {
					const id = ImportRunId.make(`recovery-${index}`);
					yield* database.transaction(
						repository.createDeliveryRun({
							userId,
							runId: id,
							integrationId,
							acceptedAt: date,
							inputSummary: {},
							source: "data-json",
							integrationLot: "sink",
							pluginInstallationId: null,
							blockReasons: [{ key: "endpoint", code: "configuration-required" }],
						}),
					);
					owners.push(id);
					yield* database.run((db) =>
						db
							.update(tables.importRun)
							.set({
								createdAt:
									index === 107
										? DateTime.toDateUtc(DateTime.add(DateTime.makeUnsafe(before), { seconds: 1 }))
										: date,
								blockDeadline: DateTime.toDateUtc(
									DateTime.add(DateTime.makeUnsafe(before), {
										days: 7,
										seconds: index === 107 ? 1 : 0,
									}),
								),
							})
							.where(eq(tables.importRun.id, id)),
					);
				}
				const sorted = owners.slice(0, 107).sort();
				for (const [index, status] of [
					[105, "pending"],
					[106, "cancelling"],
				] as const) {
					const runId = sorted[index];
					assert(runId);
					const scope = { runId, userId };
					yield* repository.releaseDelivery({
						scope,
						now: date,
						plan: { selection: {}, operation: "collect" },
						pins: {
							scriptId: "script",
							pluginRevisionId: null,
							executionId: "source-owner",
							pluginConfigRevisionId: null,
						},
					});
					if (status === "cancelling") {
						yield* repository.cancelIngestion(scope);
						const activity = {
							wait: null,
							completed: 0,
							batchId: null,
							parentId: null,
							exactTotal: null,
							lastAdvancedAt: before,
							id: "source-confirmation",
							state: "running" as const,
							kind: "finishing" as const,
							unit: kernelMessage("imports.unit.confirmation-attempts"),
						};
						const denied = yield* Effect.exit(
							database.transaction(repository.putActivity(scope, activity)),
						);
						expect(denied._tag).toBe("Failure");
						yield* database.transaction(repository.putSettlementActivity(scope, activity));
						expect((yield* repository.getIngestionRun(scope))?.activities).toEqual([activity]);
					}
				}
				const first = yield* ingestion.recoverable({ before, after: null });
				expect(first.runs.map((owner) => owner.runId)).toEqual(sorted.slice(0, 100));
				expect(first.next).toEqual<unknown>({ id: sorted[99], createdAt: before });
				const second = yield* ingestion.recoverable({ before, after: first.next });
				expect(second.runs.map((owner) => owner.runId)).toEqual(sorted.slice(100));
				expect(second.next).toBeNull();
				expect(second.runs.map((owner) => owner.runId)).not.toContain(owners[107]);
			}),
	);
	test.effect("keyset recovery pages runs whose creation times were written by the database", () =>
		Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const repository = yield* ImportsRepository;
			const userId = UserId.make("database-time-user");
			const integrationId = IntegrationId.make("database-time-integration");
			const before = DateTime.toDateUtc(DateTime.makeUnsafe("2026-10-03T11:30:00.000Z"));
			yield* database.run((db) =>
				db
					.insert(tables.user)
					.values({ id: userId, name: "Database time", email: "database-time@example.test" }),
			);
			yield* database.run((db) =>
				db
					.insert(tables.integration)
					.values({
						userId,
						lot: "sink",
						id: integrationId,
						provider: "data-json",
						providerSpecifics: {},
						clientProviderSpecifics: {},
						webhookToken: "database-time-token",
						extraSettings: { disableOnContinuousErrors: false },
					}),
			);
			const runIds = [];
			for (const fraction of ["000100", "000200", "000300", "001100", "002200"]) {
				const id = ImportRunId.make(`database-time-${fraction}`);
				yield* database.transaction(
					repository.createDeliveryRun({
						userId,
						runId: id,
						integrationId,
						inputSummary: {},
						acceptedAt: before,
						source: "data-json",
						integrationLot: "sink",
						pluginInstallationId: null,
						blockReasons: [{ key: "endpoint", code: "configuration-required" }],
					}),
				);
				yield* database.run((db) =>
					db.execute(
						sql`update import_run set created_at = ${`2026-10-03T11:00:00.${fraction}Z`}::timestamptz, block_deadline = ${`2026-10-03T11:00:00.${fraction}Z`}::timestamptz + interval '168 hours' where id = ${id}`,
					),
				);
				runIds.push(id);
			}
			const page = (after: null | IngestionRecoveryCursor) =>
				repository.listIntegrationRecoveryRuns({ after, before, limit: 1 });
			const paged = [];
			let after: null | IngestionRecoveryCursor = null;
			for (let attempt = 0; attempt < 5; attempt++) {
				const rows: ReadonlyArray<{ run: typeof tables.importRun.$inferSelect }> =
					yield* page(after);
				const last = rows.at(-1)?.run;
				if (!last) {
					break;
				}
				paged.push(last.id);
				after = {
					id: ImportRunId.make(last.id),
					createdAt: IsoUtcString.make(last.createdAt.toISOString()),
				};
			}
			expect(paged).toEqual([...runIds.slice(0, 3).sort(), ...runIds.slice(3)]);
		}),
	);
	test.effect(
		"captures a database-clock cutoff after committed database-timestamped admission",
		() =>
			Effect.gen(function* () {
				yield* TestClock.setTime(0);
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const ingestion = yield* IntegrationIngestion;
				const userId = UserId.make("cutoff-user");
				const integrationId = IntegrationId.make("cutoff-integration");
				yield* database.run((db) =>
					db
						.insert(tables.user)
						.values({ id: userId, name: "Cutoff", email: "cutoff@example.test" }),
				);
				yield* database.run((db) =>
					db
						.insert(tables.integration)
						.values({
							userId,
							lot: "sink",
							id: integrationId,
							provider: "data-json",
							providerSpecifics: {},
							clientProviderSpecifics: {},
							webhookToken: "cutoff-token",
							extraSettings: { disableOnContinuousErrors: false },
						}),
				);
				const [owner] = yield* database.run((db) =>
					db
						.insert(tables.importRun)
						.values({
							userId,
							integrationId,
							inputSummary: {},
							source: "data-json",
							integrationLot: "sink",
						})
						.returning(),
				);
				assert(owner);
				const before = yield* repository.captureRecoveryCutoff();
				expect(before >= owner.createdAt.toISOString()).toBe(true);
				expect(before > (yield* DateTime.nowAsDate).toISOString()).toBe(true);
				const recovered = [];
				let after: null | IngestionRecoveryCursor = null;
				do {
					const page: Effect.Success<ReturnType<typeof ingestion.recoverable>> =
						yield* ingestion.recoverable({ after, before });
					recovered.push(...page.runs.map((run) => run.runId));
					after = page.next;
				} while (after);
				expect(recovered).toContain(ImportRunId.make(owner.id));
			}),
	);
});
