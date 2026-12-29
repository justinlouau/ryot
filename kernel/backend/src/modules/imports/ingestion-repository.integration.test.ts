import { expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import type {
	IngestionBatch,
	IngestionCapture,
	IngestionScope,
} from "@ryot-io/contract/modules/imports/ingestion";
import {
	ImportRunId,
	IntegrationId,
	PluginPackageId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { genericImportChunkOperationIds } from "@ryot-io/plugin-backend-sdk/imports";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { layer } from "@ryot-io/testing/effect-test";
import { randomUuid } from "@ryot-io/testing/random";
import { makeRecordingTracer, recordedStatements } from "@ryot-io/testing/recording-tracer";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { DateTime, Deferred, Effect, Fiber, Layer, type Tracer } from "effect";

import { IntegrationsRepository } from "#modules/integrations/repository";
import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import {
	beginIngestionRetirement,
	pluginRepositoriesLayer,
} from "#modules/plugins/store.test-support";
import { isUniqueConstraintError } from "#platform/db/errors";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { ingestionTestSource } from "./ingestion.test-support";
import { ImportsRepository } from "./repository";
import { makeUpgradeReportService } from "./upgrade-report";

const userId = UserId.make("ingestion-owner");
const integrationId = IntegrationId.make("ingestion-integration");
const acceptedAt = new Date("2026-10-01T00:00:00.000Z");
const deadline = new Date("2026-10-08T00:00:00.000Z");
const pins = {
	scriptId: "script",
	pluginRevisionId: null,
	executionId: "source-owner",
	pluginConfigRevisionId: null,
};
const plan = { selection: {}, operation: "collect" };
const reasons = [{ key: "endpoint", code: "configuration-required" as const }];

const seed = Layer.effectDiscard(
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db.insert(tables.user).values({ id: userId, name: "Owner", email: "ingestion@example.test" }),
		);
		yield* session.run((db) =>
			db
				.insert(tables.integration)
				.values({
					userId,
					lot: "sink",
					id: integrationId,
					provider: "data-json",
					providerSpecifics: {},
					clientProviderSpecifics: {},
					webhookToken: "ingestion-webhook",
					extraSettings: { disableOnContinuousErrors: false },
				}),
		);
	}),
);

let deliveries = 0;
const nextRunId = () => ImportRunId.make(`delivery-${String(deliveries++).padStart(4, "0")}`);

const deliveryRun = Effect.fn(function* (blockReasons: typeof reasons) {
	const scope = { userId, runId: nextRunId() } satisfies IngestionScope;
	yield* (yield* DatabaseSession).transaction(
		(yield* ImportsRepository).createDeliveryRun({
			...scope,
			acceptedAt,
			blockReasons,
			integrationId,
			inputSummary: {},
			source: "data-json",
			integrationLot: "sink",
			pluginInstallationId: null,
		}),
	);
	return scope;
});
const blockedRun = () => deliveryRun(reasons);

const runningRun = Effect.fn(function* () {
	const scope = yield* blockedRun();
	const repository = yield* ImportsRepository;
	expect(yield* repository.releaseDelivery({ plan, pins, scope, now: acceptedAt })).toBe(true);
	expect(yield* repository.startIngestion({ scope, startedAt: acceptedAt })).toBe(true);
	return scope;
});

const turnTarget = (scope: IngestionScope) => ({
	deferredName: "turn",
	executionId: scope.runId,
	workflowName: "integration-run",
});
const capture: IngestionCapture = {
	ordinal: 0,
	state: "captured",
	phase: "collection",
	id: "source-page-0",
	checkpoint: { next: "page-1" },
	payload: { byteSize: 42, checksum: "checksum", locator: "opaque-object" },
};
const batch: IngestionBatch = {
	ordinal: 0,
	summary: [],
	id: "batch-0",
	state: "pending",
	captureId: capture.id,
	inputFingerprint: "batch-input",
};
const summary = [
	{
		recordKind: "logged-entry",
		unit: { key: "test.entries", namespace: "plugin" },
		counts: { created: 2, updated: 0, skipped: 3, unchanged: 1, unsuccessful: 1 },
	},
];

layer(
	seed.pipe(
		Layer.provideMerge(IntegrationsRepository.layer),
		Layer.provideMerge(
			pluginRepositoriesLayer.pipe(Layer.provideMerge(PluginConfigEncryptionKey.layer)),
		),
		Layer.provideMerge(ImportsRepository.layer),
		Layer.provideMerge(isolatedDatabaseLayer("ingestion_repository")),
	),
)((test) => {
	test.effect(
		"preserves committed destinations through cancellation, deletion and filtered paging",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const report = yield* makeUpgradeReportService;
				const other = UserId.make("upgrade-other");
				yield* session.run((db) =>
					db
						.insert(tables.user)
						.values({ id: other, name: "Other", email: "upgrade@example.test" }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({ userId, id: "target", name: "Target", entitySchemaSlug: "target" }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.event)
						.values({
							userId,
							id: "written",
							entityId: "target",
							occurredAt: acceptedAt,
							eventSchemaSlug: "entry",
						}),
				);
				yield* session.run((db) =>
					db
						.insert(tables.upgradeOutcome)
						.values(
							Array.from({ length: 53 }, (_, index) => ({
								name: "Sample",
								sourceKind: "fixture",
								sourceId: String(index),
								admissionKey: "upgrade",
								status: "pending" as const,
								operationId: String(index),
								category: "activity" as const,
								userId: index === 52 ? other : userId,
								occurredAt: index === 1 ? acceptedAt : null,
								entityId: index === 0 || index === 51 ? "parent" : null,
							})),
						),
				);
				const run = yield* session.transaction(
					repository.createManualRun({
						userId,
						inputSummary: {},
						source: "fixture",
						admissionKey: "upgrade",
						pluginInstallationId: null,
					}),
				);
				const scope = { userId, runId: run.id };
				yield* session.transaction(repository.pinIngestion({ plan, pins, scope }));
				yield* repository.startIngestion({ scope, startedAt: acceptedAt });
				const transfer = session.transaction(
					repository.recordTransferredEvents(scope, [{ operationId: "0", eventId: "written" }]),
				);
				yield* transfer;
				yield* transfer;
				const detail = { namespace: "fixture", params: { position: 2 }, key: "failure.unmatched" };
				yield* session.transaction(
					repository.recordOutcome(scope, {
						operationId: "1",
						recordKind: "entry",
						result: "unsuccessful",
						inputFingerprint: "input",
						unit: { key: "unit.entry", namespace: "fixture" },
						reason: { detail, key: null, code: "provider-resolution-failed" },
						attribution: { recordId: "1", sourceLabel: null, sourceIdentifier: null },
					}),
				);
				expect(yield* report.list(userId, { status: "attention" })).toMatchObject({
					totals: { omitted: 0, pending: 50, attention: 1, transferred: 1 },
					rows: [
						{
							detail,
							occurredAt: acceptedAt.toISOString(),
							reason: { key: "upgrade.reason.missing" },
						},
					],
				});
				yield* repository.cancelIngestion(scope);
				yield* session.transaction(
					repository.settleIngestion({ scope, status: "cancelled", finishedAt: deadline }),
				);
				yield* session.run((db) =>
					db.delete(tables.importRun).where(eq(tables.importRun.id, run.id)),
				);
				const result = yield* report.list(userId, { status: "transferred" });
				expect(result.totals).toEqual({ pending: 0, omitted: 0, attention: 51, transferred: 1 });
				expect(result.rows).toMatchObject([
					{ reason: null, entityId: "target", status: "transferred" },
				]);
				const first = yield* report.list(userId, { status: "attention" });
				expect(first.nextOffset).toBe(50);
				expect(first.rows).toHaveLength(50);
				const last = yield* report.list(userId, { offset: 50, status: "attention" });
				expect(last.nextOffset).toBeNull();
				expect(last.rows).toMatchObject([
					{ remedy: "imports", reason: { key: "upgrade.reason.stopped" } },
				]);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({ userId, id: "parent", name: "Parent", entitySchemaSlug: "target" }),
				);
				yield* session.run((db) =>
					db
						.update(tables.upgradeOutcome)
						.set({ reason: "missing" })
						.where(eq(tables.upgradeOutcome.sourceId, "51")),
				);
				expect(
					(yield* report.list(userId, { offset: 50, status: "attention" })).rows,
				).toMatchObject([{ remedy: null, entityId: "parent" }]);
				expect((yield* report.list(other, {})).totals).toEqual({
					pending: 1,
					omitted: 0,
					attention: 0,
					transferred: 0,
				});
			}),
	);
	test.effect(
		"preserves the exact seven-day blocked deadline across Berlin's fall-back transition",
		() =>
			Effect.gen(function* () {
				const timezone = "Europe/Berlin";
				const receivedAt = DateTime.toDate(DateTime.makeUnsafe("2026-10-22T06:27:50.994Z"));
				const expectedDeadline = "2026-10-29T06:27:50.994Z";
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const scope = { userId, runId: nextRunId() } satisfies IngestionScope;
				yield* database.transaction(
					Effect.gen(function* () {
						yield* database.run((db) =>
							db.execute(sql`select set_config('TimeZone', ${timezone}, true)`),
						);
						yield* repository.createDeliveryRun({
							...scope,
							integrationId,
							inputSummary: {},
							source: "data-json",
							blockReasons: reasons,
							acceptedAt: receivedAt,
							integrationLot: "sink",
							pluginInstallationId: null,
						});
					}),
				);
				const deadlineAt = DateTime.makeUnsafe(expectedDeadline);

				expect(yield* repository.getIngestionRun(scope)).toMatchObject({
					status: "blocked",
					blockDeadline: expectedDeadline,
				});
				expect(
					yield* repository.expireDelivery({
						scope,
						now: DateTime.toDateUtc(DateTime.subtract(deadlineAt, { milliseconds: 1 })),
					}),
				).toBe(false);
				expect(
					yield* repository.expireDelivery({ scope, now: DateTime.toDateUtc(deadlineAt) }),
				).toBe(true);
			}),
	);
	test.effect("encrypts prepared release state and binds it to its ingestion scope", () =>
		Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const repository = yield* ImportsRepository;
			const scope = yield* blockedRun();
			const releasePlan = { ...plan, selection: { provider: "provider" } };
			const marker = "prepared-release-private-value";
			const preparedRelease = {
				plan: releasePlan,
				entitlement: "pro" as const,
				state: {
					...ingestionTestSource,
					sourcePayload: { credential: marker },
					executionSettings: {
						userSettings: { timezone: "Pacific/Auckland" },
						integration: {
							name: null,
							minimumProgress: 10,
							maximumProgress: 90,
							providerSpecifics: { token: marker, provider: "provider" },
						},
					},
				},
			};
			const releasePins = {
				executionId: `${scope.runId}-import`,
				scriptId: ingestionTestSource.workflowScriptId,
				pluginRevisionId: ingestionTestSource.pluginRevision.revisionId,
				pluginConfigRevisionId: ingestionTestSource.pluginRevision.configRevisionId,
			};

			yield* database.transaction(
				repository.reserveIngestionPins(scope, releasePins, preparedRelease),
			);
			const [storedRun] = yield* database.run((db) =>
				db
					.select({ preparedRelease: tables.importRun.preparedRelease })
					.from(tables.importRun)
					.where(eq(tables.importRun.id, scope.runId))
					.limit(1),
			);
			assert(storedRun?.preparedRelease);
			expect(storedRun.preparedRelease).toMatchObject({ plan: releasePlan, entitlement: "pro" });
			expect(stableStringify(storedRun.preparedRelease)).not.toContain(marker);
			expect(stableStringify(storedRun.preparedRelease)).not.toContain("Pacific/Auckland");
			expect(yield* repository.getPreparedRelease(scope)).toEqual(preparedRelease);

			const otherScope = yield* blockedRun();
			yield* database.run((db) =>
				db
					.update(tables.importRun)
					.set({ pins: releasePins, preparedRelease: storedRun.preparedRelease })
					.where(eq(tables.importRun.id, otherScope.runId)),
			);
			const crossScope = yield* Effect.exit(repository.getPreparedRelease(otherScope));
			expect(crossScope._tag).toBe("Failure");
		}),
	);

	test.effect(
		"arbitrates competing deliveries until committed application settles and releases failed owners",
		() =>
			Effect.gen(function* () {
				const repository = yield* ImportsRepository;
				const database = yield* DatabaseSession;
				const first = yield* blockedRun();
				const second = yield* blockedRun();
				for (const scope of [first, second]) {
					expect(yield* repository.releaseDelivery({ plan, pins, scope, now: acceptedAt })).toBe(
						true,
					);
				}
				const starts = yield* Effect.forEach(
					[first, second],
					(scope) =>
						database.transaction(
							repository.startIntegrationIngestion({ scope, integrationId, startedAt: acceptedAt }),
						),
					{ concurrency: "unbounded" },
				);
				expect(starts.filter(Boolean)).toHaveLength(1);
				const winner = starts[0] ? first : second;
				const waiting = starts[0] ? second : first;
				expect(
					yield* repository.startIntegrationIngestion({
						scope: winner,
						integrationId,
						startedAt: acceptedAt,
					}),
				).toBe(true);
				expect(
					yield* repository.startIntegrationIngestion({
						integrationId,
						scope: waiting,
						startedAt: acceptedAt,
					}),
				).toBe(false);
				expect(
					yield* repository.settleIngestion({
						scope: winner,
						status: "failed",
						finishedAt: acceptedAt,
					}),
				).toBe(true);
				expect(
					yield* repository.startIntegrationIngestion({
						integrationId,
						scope: waiting,
						startedAt: acceptedAt,
					}),
				).toBe(true);
				expect(
					yield* repository.settleIngestion({
						scope: waiting,
						status: "completed",
						finishedAt: acceptedAt,
					}),
				).toBe(true);
			}),
	);
	test.effect("starts competing deliveries in acceptance order", () =>
		Effect.gen(function* () {
			const repository = yield* ImportsRepository;
			const database = yield* DatabaseSession;
			const runs = [yield* blockedRun(), yield* blockedRun()];
			const [earlier, later] = (yield* database.run((db) =>
				db
					.select({ runId: tables.importRun.id })
					.from(tables.importRun)
					.where(
						inArray(
							tables.importRun.id,
							runs.map(({ runId }) => runId),
						),
					)
					.orderBy(asc(tables.importRun.createdAt), asc(tables.importRun.id)),
			)).map(({ runId }) => runs.find((run) => run.runId === runId));
			assert(earlier && later);
			for (const scope of [earlier, later]) {
				expect(yield* repository.releaseDelivery({ plan, pins, scope, now: acceptedAt })).toBe(
					true,
				);
			}
			const start = (scope: IngestionScope) =>
				repository.startIntegrationIngestion({ scope, integrationId, startedAt: acceptedAt });
			expect(yield* start(later)).toBe(false);
			expect(yield* start(earlier)).toBe(true);
			expect(
				yield* repository.settleIngestion({
					scope: earlier,
					status: "completed",
					finishedAt: acceptedAt,
				}),
			).toBe(true);
			expect(yield* start(later)).toBe(true);
			expect(
				yield* repository.settleIngestion({
					scope: later,
					status: "completed",
					finishedAt: acceptedAt,
				}),
			).toBe(true);
		}),
	);
	test.effect("wakes waiting deliveries one at a time as the run ahead of them ends", () =>
		Effect.gen(function* () {
			const repository = yield* ImportsRepository;
			const database = yield* DatabaseSession;
			const runs: IngestionScope[] = [];
			for (const minute of [0, 1, 2]) {
				const scope = yield* blockedRun();
				expect(yield* repository.releaseDelivery({ plan, pins, scope, now: acceptedAt })).toBe(
					true,
				);
				yield* database.run((db) =>
					db
						.update(tables.importRun)
						.set({ createdAt: new Date(acceptedAt.getTime() + minute * 60_000) })
						.where(eq(tables.importRun.id, scope.runId)),
				);
				runs.push(scope);
			}
			const [first, second, third] = runs;
			assert(first && second && third);
			const wait = (scope: IngestionScope) =>
				database.transaction(
					repository.awaitIntegrationTurn({ scope, integrationId, target: turnTarget(scope) }),
				);
			const takeTurns = database.transaction(
				repository.takeIntegrationTurns({ userId, integrationId }),
			);
			const settle = (scope: IngestionScope, status: "failed" | "cancelled") =>
				repository.settleIngestion({ scope, status, finishedAt: acceptedAt });
			expect(yield* wait(first)).toBe(false);
			expect(
				yield* repository.startIntegrationIngestion({
					scope: first,
					integrationId,
					startedAt: acceptedAt,
				}),
			).toBe(true);
			expect(yield* wait(second)).toBe(true);
			expect(yield* wait(third)).toBe(true);
			expect(yield* takeTurns).toEqual([]);
			expect(yield* settle(first, "failed")).toBe(true);
			expect(yield* takeTurns).toEqual([turnTarget(second)]);
			expect(yield* takeTurns).toEqual([]);
			expect(yield* settle(second, "failed")).toBe(true);
			expect(yield* repository.cancelIngestion(third)).toBe(true);
			expect(yield* settle(third, "cancelled")).toBe(true);
			expect(yield* takeTurns).toEqual([turnTarget(third)]);
		}),
	);
	test.effect("keeps a delivery's copies of its input until it starts", () =>
		Effect.gen(function* () {
			const repository = yield* ImportsRepository;
			const database = yield* DatabaseSession;
			const waiting = yield* blockedRun();
			const started = yield* runningRun();
			const envelope: IngestionCapture = {
				ordinal: 33,
				state: "sealed",
				checkpoint: null,
				phase: "collection",
				id: "admitted-envelope",
				payload: { byteSize: 1, locator: "envelope", checksum: "envelope" },
			};
			const store = Effect.fnUntraced(function* (scope: IngestionScope) {
				const { id, state, phase, ordinal, payload, checkpoint } = envelope;
				assert(payload);
				yield* database.transaction(
					Effect.gen(function* () {
						yield* repository.reservePayload(scope, {
							id,
							ordinal,
							payload,
							checkpoint,
							capturePhase: phase,
							recoveryBytes: "YQ==",
							captureState: "sealed",
							inputFingerprint: state,
						});
						yield* repository.publishCapture(scope, envelope);
						yield* repository.clearPayloadRecovery(scope, id);
					}),
				);
			});
			const copies = (owner = userId) =>
				repository.listInputCopies({
					userId: owner,
					ids: [envelope.id],
					runIds: [waiting.runId, started.runId],
				});
			yield* store(waiting);
			yield* store(started);
			expect(yield* copies()).toEqual([
				{ id: envelope.id, runId: waiting.runId, bytes: Buffer.from("a") },
			]);
			expect(yield* copies(UserId.make("someone-else"))).toEqual([]);
			const settle = (scope: IngestionScope) =>
				repository.settleIngestion({ scope, status: "completed", finishedAt: acceptedAt });
			expect(yield* settle(started)).toBe(true);
			expect(
				yield* repository.releaseDelivery({ plan, pins, scope: waiting, now: acceptedAt }),
			).toBe(true);
			expect(
				yield* database.transaction(
					repository.startIntegrationIngestion({
						integrationId,
						scope: waiting,
						startedAt: acceptedAt,
					}),
				),
			).toBe(true);
			expect(yield* copies()).toEqual([]);
			expect(yield* settle(waiting)).toBe(true);
		}),
	);
	test.effect("lets later deliveries go ahead of one that is yet to be released", () =>
		Effect.gen(function* () {
			const repository = yield* ImportsRepository;
			const database = yield* DatabaseSession;
			const unreleased = yield* deliveryRun([]);
			const released = yield* blockedRun();
			const waiting = yield* blockedRun();
			for (const scope of [released, waiting]) {
				expect(yield* repository.releaseDelivery({ plan, pins, scope, now: acceptedAt })).toBe(
					true,
				);
			}
			const finish = Effect.fnUntraced(function* (scope: IngestionScope) {
				expect(yield* repository.cancelIngestion(scope)).toBe(true);
				return yield* repository.settleIngestion({
					scope,
					status: "cancelled",
					finishedAt: acceptedAt,
				});
			});
			expect((yield* repository.getIngestionRunControl(unreleased))?.status).toBe("pending");
			expect(
				yield* repository.startIntegrationIngestion({
					integrationId,
					scope: released,
					startedAt: acceptedAt,
				}),
			).toBe(true);
			expect(
				yield* database.transaction(
					repository.awaitIntegrationTurn({
						integrationId,
						scope: waiting,
						target: turnTarget(waiting),
					}),
				),
			).toBe(true);
			expect(yield* finish(released)).toBe(true);
			expect(
				yield* database.transaction(repository.takeIntegrationTurns({ userId, integrationId })),
			).toEqual([turnTarget(waiting)]);
			expect(yield* finish(waiting)).toBe(true);
			yield* repository.blockDelivery(unreleased, reasons);
			expect(yield* repository.getIngestionRunControl(unreleased)).toMatchObject({
				status: "blocked",
				blockReasons: reasons,
			});
			expect(
				yield* repository.releaseDelivery({ plan, pins, now: acceptedAt, scope: unreleased }),
			).toBe(true);
			yield* repository.blockDelivery(unreleased, reasons);
			expect((yield* repository.getIngestionRunControl(unreleased))?.status).toBe("pending");
			expect(yield* finish(unreleased)).toBe(true);
		}),
	);
	test.effect(
		"ends the named waiting deliveries while the queue is the one they were chosen from",
		() =>
			Effect.gen(function* () {
				const repository = yield* ImportsRepository;
				const database = yield* DatabaseSession;
				const accept = Effect.fnUntraced(function* (minute: number) {
					const scope = yield* deliveryRun([]);
					yield* database.transaction(
						repository.publishCapture(scope, { ...capture, id: "admitted-envelope" }),
					);
					yield* database.run((db) =>
						db
							.update(tables.importRun)
							.set({ createdAt: new Date(acceptedAt.getTime() + minute * 60_000) })
							.where(eq(tables.importRun.id, scope.runId)),
					);
					return scope;
				});
				const release = (scope: IngestionScope) =>
					repository.releaseDelivery({ plan, pins, scope, now: acceptedAt });
				const running = yield* accept(0);
				const early = yield* accept(1);
				const second = yield* accept(3);
				const first = yield* accept(2);
				const between = yield* accept(4);
				const third = yield* accept(5);
				for (const scope of [running, first, second, third]) {
					expect(yield* release(scope)).toBe(true);
				}
				expect(yield* repository.startIngestion({ scope: running, startedAt: acceptedAt })).toBe(
					true,
				);
				const waiting = repository
					.listWaitingDeliveries({ userId, integrationId })
					.pipe(Effect.map((rows) => rows.map(({ runId }) => runId)));
				const end = (
					shown: ReadonlyArray<IngestionScope>,
					named: ReadonlyArray<IngestionScope>,
					owner = userId,
				) =>
					database.transaction(
						repository.endWaitingDeliveries({
							integrationId,
							userId: owner,
							endedAt: acceptedAt,
							shown: shown.map(({ runId }) => runId),
							runIds: named.map(({ runId }) => runId),
						}),
					);
				expect(yield* repository.listWaitingDeliveries({ userId, integrationId })).toEqual([
					{ byteSize: 42, runId: first.runId },
					{ byteSize: 42, runId: second.runId },
				]);
				expect(yield* end([first, second], [first], UserId.make("someone-else"))).toEqual([]);
				expect(yield* release(early)).toBe(true);
				expect(yield* end([first, second], [first])).toEqual([]);
				expect(yield* release(between)).toBe(true);
				const queue = [early, first, second, between, third];
				expect(yield* waiting).toEqual(queue.map(({ runId }) => runId));
				expect(yield* end([early, first, second], [running, first])).toEqual([first.runId]);
				expect(yield* waiting).not.toContain(first.runId);
				for (const scope of [running, early, second, between, third]) {
					yield* repository.cancelIngestion(scope);
					yield* repository.settleIngestion({ scope, status: "cancelled", finishedAt: acceptedAt });
				}
			}),
	);
	test.effect("fails a delivery that waits for setup", () =>
		Effect.gen(function* () {
			const repository = yield* ImportsRepository;
			const scope = yield* blockedRun();
			const database = yield* DatabaseSession;
			expect(yield* database.transaction(repository.finishActivities(scope, "failed"))).toBe(
				"failed",
			);
			expect(
				yield* repository.settleIngestion({
					scope,
					status: "failed",
					finishedAt: acceptedAt,
					failureReason: { code: "captured-input-unavailable" },
				}),
			).toBe(true);
		}),
	);
	test.effect("expires a delivery nothing released by its deadline", () =>
		Effect.gen(function* () {
			const repository = yield* ImportsRepository;
			const scope = yield* deliveryRun([]);
			expect(yield* repository.expireDelivery({ scope, now: acceptedAt })).toBe(false);
			expect(yield* repository.expireDelivery({ scope, now: deadline })).toBe(true);
		}),
	);
	test.effect("fails the start of a pending delivery whose integration is being removed", () =>
		Effect.gen(function* () {
			const repository = yield* ImportsRepository;
			const database = yield* DatabaseSession;
			const scope = yield* blockedRun();
			expect(yield* repository.releaseDelivery({ plan, pins, scope, now: acceptedAt })).toBe(true);
			const setRetiring = (retiring: boolean) =>
				database.run((db) =>
					db
						.update(tables.integration)
						.set({ retiring })
						.where(eq(tables.integration.id, integrationId)),
				);
			yield* setRetiring(true);
			assertExitFails(
				yield* Effect.exit(
					repository.startIntegrationIngestion({ scope, integrationId, startedAt: acceptedAt }),
				),
				new DbError({ message: "Integration can no longer run its delivery" }),
			);
			yield* setRetiring(false);
			expect(
				yield* repository.settleIngestion({ scope, status: "failed", finishedAt: acceptedAt }),
			).toBe(true);
		}),
	);
	test.effect("aborts an admission while the account's writer goes on to its run", () =>
		Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const repository = yield* ImportsRepository;
			const scope = yield* blockedRun();
			const held = yield* Deferred.make<void>();
			const release = yield* Deferred.make<void>();
			expect(yield* repository.cancelIngestion(scope)).toBe(true);
			const writer = yield* Effect.forkChild(
				database.transaction(
					Effect.gen(function* () {
						yield* database.acquireUserWriteLock(userId);
						yield* Deferred.succeed(held, undefined);
						yield* Deferred.await(release);
						yield* database.run((db) =>
							db
								.select({ id: tables.importRun.id })
								.from(tables.importRun)
								.where(eq(tables.importRun.id, scope.runId))
								.for("update"),
						);
					}),
				),
			);
			yield* Deferred.await(held);
			const abort = yield* Effect.forkChild(
				database.transaction(
					repository
						.abortAdmission(scope)
						.pipe(Effect.tap(() => repository.takeIntegrationTurns({ userId, integrationId }))),
				),
			);
			yield* database
				.run((db) =>
					db.execute<{ waiting: boolean }>(
						sql`select exists(select 1 from pg_locks where locktype = 'advisory' and not granted
							and database = (select oid from pg_database where datname = current_database())) as waiting`,
						"objects",
					),
				)
				.pipe(Effect.repeat({ until: ([row]) => row?.waiting === true }));
			yield* Deferred.succeed(release, undefined);
			yield* Fiber.join(writer);
			expect(yield* Fiber.join(abort)).toBe(true);
		}),
	);
	test.effect("lets a request be made again once its run gives up its submission key", () =>
		Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const repository = yield* ImportsRepository;
			const claim = (runId: ImportRunId) =>
				database.transaction(
					repository.claimSubmission({
						runId,
						userId,
						key: "again",
						integrationId,
						digest: "request",
						uploadTokenHash: null,
					}),
				);
			const first = yield* blockedRun();
			const second = yield* blockedRun();
			expect(yield* claim(first.runId)).toBeNull();
			yield* repository.releaseSubmission(second);
			expect(yield* claim(second.runId)).toMatchObject({ runId: first.runId });
			yield* repository.releaseSubmission(first);
			expect(yield* claim(second.runId)).toBeNull();
			yield* repository.cancelIngestion(first);
			expect(yield* database.transaction(repository.abortAdmission(first))).toBe(true);
			yield* repository.cancelIngestion(second);
			expect(yield* database.transaction(repository.abortAdmission(second))).toBe(true);
			const third = yield* blockedRun();
			expect(yield* claim(third.runId)).toBeNull();
			yield* repository.cancelIngestion(third);
			yield* repository.settleIngestion({
				scope: third,
				status: "cancelled",
				finishedAt: acceptedAt,
			});
		}),
	);
	test.effect("accepts a delivery while another admission holds the account's row", () =>
		Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const held = yield* Deferred.make<void>();
			const release = yield* Deferred.make<void>();
			const admission = yield* Effect.forkChild(
				database.transaction(
					database
						.run((db) =>
							db
								.select({ id: tables.user.id })
								.from(tables.user)
								.where(eq(tables.user.id, userId))
								.for("share"),
						)
						.pipe(
							Effect.andThen(Deferred.succeed(held, undefined)),
							Effect.andThen(Deferred.await(release)),
						),
				),
			);
			yield* Deferred.await(held);
			const scope = yield* blockedRun();
			yield* Deferred.succeed(release, undefined);
			yield* Fiber.join(admission);
			expect((yield* (yield* ImportsRepository).getIngestionRunControl(scope))?.status).toBe(
				"blocked",
			);
		}),
	);
	test.effect(
		"expiry and cancellation retire a prepared release without extending its acceptance deadline",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const retained = {
					...pins,
					scriptId: ingestionTestSource.workflowScriptId,
					pluginRevisionId: ingestionTestSource.pluginRevision.revisionId,
					pluginConfigRevisionId: ingestionTestSource.pluginRevision.configRevisionId,
				};
				for (const terminal of ["expired", "cancelled"] as const) {
					const scope = yield* blockedRun();
					yield* database.transaction(
						repository.reserveIngestionPins(scope, retained, {
							plan,
							entitlement: null,
							state: ingestionTestSource,
						}),
					);
					if (terminal === "expired") {
						expect(yield* repository.expireDelivery({ scope, now: deadline })).toBe(true);
					} else {
						yield* repository.cancelIngestion(scope);
						yield* repository.settleIngestion({
							scope,
							status: "cancelled",
							finishedAt: acceptedAt,
						});
					}
					expect(
						yield* repository.releaseDelivery({ plan, scope, pins: retained, now: acceptedAt }),
					).toBe(false);
					expect((yield* repository.getIngestionRun(scope))?.blockDeadline).toBe(
						deadline.toISOString(),
					);
					const run = { runId: scope.runId, userId: scope.userId };
					const settled = yield* repository.getRunById(run);
					expect(yield* repository.releaseIngestionPins(scope)).toBe(true);
					expect(yield* repository.getPreparedRelease(scope)).toBeNull();
					expect((yield* repository.getRunById(run))?.updatedAt).toBe(settled?.updatedAt);
				}
			}),
	);
	test.effect(
		"retains the prepared release atomically, rejects replanning, and preserves the original deadline",
		() =>
			Effect.gen(function* () {
				const scope = yield* blockedRun();
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const retained = {
					...pins,
					scriptId: ingestionTestSource.workflowScriptId,
					pluginRevisionId: ingestionTestSource.pluginRevision.revisionId,
					pluginConfigRevisionId: ingestionTestSource.pluginRevision.configRevisionId,
				};
				const prepared = { plan, entitlement: null, state: ingestionTestSource };
				yield* database.transaction(repository.reserveIngestionPins(scope, retained, prepared));
				expect(yield* repository.getPreparedRelease(scope)).toEqual(prepared);
				expect(
					yield* repository.releaseDelivery({
						scope,
						pins: retained,
						now: acceptedAt,
						plan: { selection: {}, operation: "changed" },
					}),
				).toBe(false);
				assertExitFails(
					yield* Effect.exit(
						database.transaction(
							repository.reserveIngestionPins(
								scope,
								{ ...retained, pluginConfigRevisionId: "changed" },
								prepared,
							),
						),
					),
					new DbError({ message: "Ingestion pin reservation changed" }),
				);
				expect(
					yield* repository.releaseDelivery({ plan, scope, pins: retained, now: acceptedAt }),
				).toBe(true);
				expect((yield* repository.getIngestionRun(scope))?.blockDeadline).toBe(
					deadline.toISOString(),
				);
			}),
	);
	test.effect(
		"fences admission and release before integration deletion even when admission raced retirement",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const integrations = yield* IntegrationsRepository;
				const id = IntegrationId.make("retiring-integration");
				yield* database.run((db) =>
					db
						.insert(tables.integration)
						.values({
							id,
							userId,
							lot: "sink",
							provider: "data-json",
							providerSpecifics: {},
							clientProviderSpecifics: {},
							webhookToken: "retiring-token",
							extraSettings: { disableOnContinuousErrors: false },
						}),
				);
				const admit = Effect.suspend(() => {
					const runId = nextRunId();
					return repository
						.createDeliveryRun({
							runId,
							userId,
							acceptedAt,
							inputSummary: {},
							integrationId: id,
							source: "data-json",
							blockReasons: reasons,
							integrationLot: "sink",
							pluginInstallationId: null,
						})
						.pipe(Effect.as(runId));
				});
				const accepted = yield* database.transaction(admit);
				const acceptedScope = { userId, runId: accepted };
				const reservation = {
					ordinal: 0,
					checkpoint: null,
					id: "released-page",
					recoveryBytes: "YQ==",
					captureState: "sealed" as const,
					inputFingerprint: "fingerprint",
					capturePhase: "collection" as const,
					payload: { byteSize: 1, locator: "owned", checksum: "checksum" },
				};
				const unrelated = yield* blockedRun();
				yield* database.transaction(
					Effect.gen(function* () {
						yield* repository.reservePayload(acceptedScope, reservation);
						yield* repository.reservePayload(acceptedScope, {
							...reservation,
							ordinal: 1,
							id: "live-page",
						});
						yield* repository.reservePayload(unrelated, reservation);
					}),
				);
				yield* repository.releasePayloadReservation(acceptedScope, reservation.id);
				yield* repository.releasePayloadReservation(unrelated, reservation.id);
				const [admission] = yield* Effect.all(
					[
						Effect.exit(database.transaction(admit)),
						database.transaction(integrations.beginRetirement({ userId, integrationId: id })),
					],
					{ concurrency: "unbounded" },
				);
				assertExitFails(
					yield* Effect.exit(database.transaction(admit)),
					new DbError({ message: "Integration ingestion owner has retired" }),
				);
				assertExitFails(
					yield* Effect.exit(integrations.deleteForUser({ userId, integrationId: id })),
					new DbError({ message: "Integration retirement cleanup is incomplete" }),
				);
				expect(
					yield* repository.releaseDelivery({
						pins,
						plan,
						now: acceptedAt,
						scope: { userId, runId: accepted },
					}),
				).toBe(false);
				if (admission._tag === "Success") {
					const scope = { userId, runId: admission.value };
					expect(yield* repository.releaseDelivery({ pins, plan, scope, now: acceptedAt })).toBe(
						false,
					);
					const retired = yield* database.transaction(
						repository.retireRuns({ userId, integrationId: id }),
					);
					expect(retired.map((run) => run.id)).toContain(admission.value);
					expect((yield* repository.getIngestionRun(scope))?.status).toBe("cancelling");
				}
				for (const run of yield* database.transaction(
					repository.retireRuns({ userId, integrationId: id }),
				)) {
					yield* repository.settleIngestion({
						status: "cancelled",
						finishedAt: acceptedAt,
						scope: { userId, runId: ImportRunId.make(run.id) },
					});
				}
				yield* integrations.deleteForUser({
					integrationId: id,
					userId: UserId.make("other-owner"),
				});
				expect(
					yield* repository.getPayloadReservation(acceptedScope, reservation.id),
				).not.toBeNull();
				assertExitFails(
					yield* Effect.exit(integrations.deleteForUser({ userId, integrationId: id })),
					new DbError({ message: "Integration retirement cleanup is incomplete" }),
				);
				expect(
					yield* repository.getPayloadReservation(acceptedScope, reservation.id),
				).not.toBeNull();
				expect(yield* repository.getPayloadReservation(acceptedScope, "live-page")).toMatchObject({
					released: false,
					payload: reservation.payload,
				});
				yield* repository.releasePayloadReservation(acceptedScope, "live-page");
				yield* integrations.deleteForUser({ userId, integrationId: id });
				expect(yield* integrations.getForUser({ userId, integrationId: id })).toBeNull();
				expect(yield* repository.getIngestionRun(acceptedScope)).toBeNull();
				expect(yield* repository.getPayloadReservation(unrelated, reservation.id)).toMatchObject({
					released: true,
				});
			}),
	);
	test.effect(
		"fences manual admission before installation cleanup and retains its locator owners",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				yield* database.run((db) =>
					db
						.insert(tables.plugin)
						.values({
							status: "inactive",
							id: "retiring-plugin",
							packageId: ingestionTestSource.pluginRevision.packageId,
						}),
				);
				yield* database.run((db) =>
					db
						.insert(tables.pluginInstallation)
						.values({ userId, id: "retiring-installation", pluginId: "retiring-plugin" }),
				);
				const admit = repository.createManualRun({
					userId,
					inputSummary: {},
					source: "fixture",
					admissionKey: null,
					pluginInstallationId: "retiring-installation",
				});
				const [admission] = yield* Effect.all(
					[
						Effect.exit(database.transaction(admit)),
						database.transaction(beginIngestionRetirement(userId, "retiring-installation")),
					],
					{ concurrency: "unbounded" },
				);
				assertExitFails(
					yield* Effect.exit(database.transaction(admit)),
					new DbError({ message: "Installation ingestion owner has retired" }),
				);
				const retired = yield* database.transaction(
					repository.retireRuns({ userId, pluginInstallationId: "retiring-installation" }),
				);
				if (admission._tag === "Success") {
					expect(retired.map((run) => run.id)).toContain(admission.value.id);
				}
			}),
	);
	test.effect(
		"releases once, keeps the fixed deadline, and does not expire a released delivery",
		() =>
			Effect.gen(function* () {
				const scope = yield* blockedRun();
				const repository = yield* ImportsRepository;
				const releases = yield* Effect.all(
					[
						repository.releaseDelivery({ plan, pins, scope, now: acceptedAt }),
						repository.releaseDelivery({ plan, pins, scope, now: acceptedAt }),
					],
					{ concurrency: "unbounded" },
				);
				expect(releases.filter(Boolean)).toHaveLength(1);
				expect(yield* repository.expireDelivery({ scope, now: deadline })).toBe(false);
				const run = yield* repository.getIngestionRun(scope);
				expect(run).toMatchObject({
					plan,
					pins,
					blockReasons: [],
					status: "pending",
					blockDeadline: deadline.toISOString(),
				});
				expect(yield* repository.startIngestion({ scope, startedAt: deadline })).toBe(true);
				expect(yield* repository.startIngestion({ scope, startedAt: deadline })).toBe(false);
			}),
	);

	test.effect("expiry wins over release at the exact deadline and records a setup reason", () =>
		Effect.gen(function* () {
			const scope = yield* blockedRun();
			const repository = yield* ImportsRepository;
			expect(yield* repository.expireDelivery({ scope, now: acceptedAt })).toBe(false);
			yield* (yield* DatabaseSession).transaction(repository.publishCapture(scope, capture));
			const results = yield* Effect.all(
				[
					repository.releaseDelivery({ plan, pins, scope, now: deadline }),
					repository.expireDelivery({ scope, now: deadline }),
				],
				{ concurrency: "unbounded" },
			);
			expect(results).toEqual([false, true]);
			expect(yield* repository.getIngestionRun(scope)).toMatchObject({
				status: "expired",
				blockReasons: reasons,
				finishedAt: deadline.toISOString(),
				expiryReason: "setup-deadline-expired",
			});
			expect(yield* repository.cancelIngestion(scope)).toBe(false);
			expect(yield* repository.releaseCapture(scope, capture.id)).toBe(true);
		}),
	);

	test.effect("selects one winner between blocked cancellation and expiry", () =>
		Effect.gen(function* () {
			const scope = yield* blockedRun();
			const repository = yield* ImportsRepository;
			const winners = yield* Effect.all(
				[repository.cancelIngestion(scope), repository.expireDelivery({ scope, now: deadline })],
				{ concurrency: "unbounded" },
			);
			expect(winners.filter(Boolean)).toHaveLength(1);
			expect(yield* repository.releaseDelivery({ plan, pins, scope, now: acceptedAt })).toBe(false);
			expect(yield* repository.startIngestion({ scope, startedAt: acceptedAt })).toBe(false);
		}),
	);

	test.effect("arbitrates release against cancellation and start against cancellation", () =>
		Effect.gen(function* () {
			const repository = yield* ImportsRepository;
			const scope = yield* blockedRun();
			const results = yield* Effect.all(
				[
					repository.releaseDelivery({ plan, pins, scope, now: acceptedAt }),
					repository.cancelIngestion(scope),
				],
				{ concurrency: "unbounded" },
			);
			expect(results[1]).toBe(true);
			expect(yield* repository.getIngestionRun(scope)).toMatchObject({ status: "cancelling" });
			const pending = yield* blockedRun();
			yield* repository.releaseDelivery({ plan, pins, scope: pending, now: acceptedAt });
			const starts = yield* Effect.all(
				[
					repository.startIngestion({ scope: pending, startedAt: acceptedAt }),
					repository.cancelIngestion(pending),
				],
				{ concurrency: "unbounded" },
			);
			expect(starts[1]).toBe(true);
			expect(yield* repository.getIngestionRun(pending)).toMatchObject({ status: "cancelling" });
			expect(yield* repository.startIngestion({ scope: pending, startedAt: acceptedAt })).toBe(
				false,
			);
		}),
	);

	test.effect("fences other users on reads and transitions", () =>
		Effect.gen(function* () {
			const scope = yield* blockedRun();
			const repository = yield* ImportsRepository;
			const denied = { ...scope, userId: UserId.make("other-user") };
			expect(yield* repository.getIngestionRun(denied)).toBeNull();
			expect(yield* repository.getIngestionRunControl(denied)).toBeNull();
			expect(
				yield* repository.releaseDelivery({ plan, pins, scope: denied, now: acceptedAt }),
			).toBe(false);
			expect(yield* repository.expireDelivery({ scope: denied, now: deadline })).toBe(false);
			expect(yield* repository.cancelIngestion(denied)).toBe(false);
		}),
	);

	test.effect("reads live execution control with one statement for a populated run", () =>
		Effect.gen(function* () {
			const scope = yield* runningRun();
			const repository = yield* ImportsRepository;
			const session = yield* DatabaseSession;
			yield* session.run((db) =>
				db
					.insert(tables.plugin)
					.values({
						status: "inactive",
						id: "control-plugin",
						packageId: PluginPackageId.make("control/plugin"),
					}),
			);
			yield* session.run((db) =>
				db
					.insert(tables.pluginInstallation)
					.values({ userId, id: "control-installation", pluginId: "control-plugin" }),
			);
			yield* session.run((db) =>
				db
					.update(tables.importRun)
					.set({ pluginInstallationId: "control-installation" })
					.where(eq(tables.importRun.id, scope.runId)),
			);
			yield* session.transaction(
				Effect.gen(function* () {
					yield* repository.publishCapture(scope, capture);
					for (let ordinal = 0; ordinal < 25; ordinal++) {
						const item = { ...batch, ordinal, id: `control-batch-${ordinal}` };
						yield* repository.registerBatch(scope, item, []);
						yield* repository.startBatch(scope, item.id);
						yield* repository.projectBatch(scope, { ...item, summary, state: "applied" });
						yield* repository.putActivity(scope, {
							wait: null,
							completed: 1,
							parentId: null,
							kind: "writing",
							exactTotal: null,
							state: "running",
							batchId: item.id,
							id: `control-activity-${ordinal}`,
							lastAdvancedAt: acceptedAt.toISOString(),
							unit: { key: "test.records", namespace: "plugin" },
						});
					}
				}),
			);
			const spans: Tracer.Span[] = [];
			const control = yield* repository
				.getIngestionRunControl(scope)
				.pipe(Effect.withTracer(makeRecordingTracer(spans)));
			const statements = recordedStatements(spans);
			expect(statements).toHaveLength(1);
			expect(statements[0]).toContain('from "import_run"');
			expect(statements[0]).not.toMatch(/import_item|import_activity/);
			expect(control).toMatchObject({
				plan,
				pins,
				id: scope.runId,
				status: "running",
				pluginId: "control-plugin",
			});
			expect(control).not.toHaveProperty("summary");
			expect(control).not.toHaveProperty("activities");
			yield* repository.cancelIngestion(scope);
			expect((yield* repository.getIngestionRunControl(scope))?.status).toBe("cancelling");
		}),
	);

	test.effect(
		"publishes immutable captures, rejects ordinal collisions, and seals collection",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				expect(yield* session.transaction(repository.publishCapture(scope, capture))).toBe(true);
				expect(yield* session.transaction(repository.publishCapture(scope, capture))).toBe(false);
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.publishCapture(scope, {
								...capture,
								payload: { byteSize: 1, locator: "changed", checksum: "changed" },
							}),
						),
					))._tag,
				).toBe("Failure");
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.publishCapture(scope, { ...capture, id: "same-ordinal" }),
						),
					))._tag,
				).toBe("Failure");
				yield* session.transaction(repository.sealCollection(scope));
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.publishCapture(scope, { ...capture, ordinal: 1, id: "late-page" }),
						),
					))._tag,
				).toBe("Failure");
				expect(yield* repository.getCapture(scope, capture.id)).toEqual(capture);
				expect(yield* repository.getCapture(scope, "late-page")).toBeNull();
			}),
	);

	test.effect(
		"registers outcome-less intents and failures so another batch cannot reuse them",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				yield* session.transaction(repository.publishCapture(scope, capture));
				const operationIds = genericImportChunkOperationIds({
					failures: [
						{
							itemIndex: 1,
							recordKind: "entry",
							sourceLabel: "Record",
							operationId: "failed-entry",
							sourceIdentifier: "record-1",
							unit: { key: "test.entries" },
						},
					],
					items: [
						{
							events: [],
							itemIndex: 0,
							relationships: [],
							recordId: "record-0",
							sourceLabel: "Record",
							sourceIdentifier: "record-0",
							subjectEntityAlias: "subject",
							entities: [
								{
									properties: {},
									name: "Subject",
									alias: "subject",
									operationId: "support-entity",
									entitySchemaSlug: "supporting",
								},
							],
						},
					],
				});
				yield* session.transaction(repository.registerBatch(scope, batch, operationIds));
				const [stored] = yield* session.run((db) =>
					db
						.select({ operationIds: tables.importItem.operationIds })
						.from(tables.importItem)
						.where(eq(tables.importItem.id, batch.id))
						.limit(1),
				);
				expect(stored?.operationIds).toEqual(["failed-entry", "support-entity"]);
				const failure = yield* Effect.flip(
					session.transaction(
						repository.registerBatch(scope, { ...batch, ordinal: 1, id: "batch-1" }, [
							"support-entity",
						]),
					),
				);
				expect(failure.message).toBe("Ingestion operation belongs to another batch");
			}),
	);

	test.effect("starts a batch once and retains only started owners", () =>
		Effect.gen(function* () {
			const scope = yield* runningRun();
			const repository = yield* ImportsRepository;
			const session = yield* DatabaseSession;
			yield* session.transaction(repository.publishCapture(scope, capture));
			yield* session.transaction(repository.registerBatch(scope, batch, []));
			expect(yield* repository.hasStartedBatch(scope)).toBe(false);
			const changed = { ...batch, ordinal: 1 };
			assertExitFails(
				yield* Effect.exit(session.transaction(repository.registerBatch(scope, changed, []))),
				new DbError({ message: "Batch identity conflict" }),
			);
			assertExitFails(
				yield* Effect.exit(
					session.transaction(repository.projectBatch(scope, { ...changed, state: "applied" })),
				),
				new DbError({ message: "Batch identity conflict" }),
			);
			expect(yield* session.transaction(repository.startBatch(scope, batch.id))).toBe(true);
			expect(yield* repository.listBatches(scope)).toEqual([
				{ result: null, data: { ...batch, state: "applying" } },
			]);
			expect(yield* repository.hasStartedBatch(scope)).toBe(true);
			expect(yield* session.transaction(repository.startBatch(scope, batch.id))).toBe(false);
			expect(yield* session.transaction(repository.startBatch(scope, "missing"))).toBe(false);
			yield* session.transaction(repository.projectBatch(scope, { ...batch, state: "applied" }));
			expect(yield* session.transaction(repository.startBatch(scope, batch.id))).toBe(false);
			expect(yield* repository.hasStartedBatch(scope)).toBe(true);
		}),
	);

	test.effect("cancellation before batch start leaves its pending owner unstarted", () =>
		Effect.gen(function* () {
			const scope = yield* runningRun();
			const repository = yield* ImportsRepository;
			const session = yield* DatabaseSession;
			yield* session.transaction(repository.publishCapture(scope, capture));
			yield* session.transaction(repository.registerBatch(scope, batch, []));
			expect(yield* repository.cancelIngestion(scope)).toBe(true);
			const exit = yield* Effect.exit(session.transaction(repository.startBatch(scope, batch.id)));
			assertExitFails(exit, new DbError({ message: "Ingestion owner is not active" }));
			expect(yield* repository.listBatches(scope)).toEqual([{ data: batch, result: null }]);
			expect(yield* repository.hasStartedBatch(scope)).toBe(false);
		}),
	);

	test.effect("rolls back registration and batch start together", () =>
		Effect.gen(function* () {
			const scope = yield* runningRun();
			const repository = yield* ImportsRepository;
			const session = yield* DatabaseSession;
			yield* session.transaction(repository.publishCapture(scope, capture));
			const error = new DbError({ message: "Admission failed" });
			const exit = yield* Effect.exit(
				session.transaction(
					Effect.gen(function* () {
						yield* repository.registerBatch(scope, batch, []);
						expect(yield* repository.startBatch(scope, batch.id)).toBe(true);
						return yield* error;
					}),
				),
			);
			assertExitFails(exit, error);
			expect(yield* repository.listBatches(scope)).toEqual([]);
			expect(yield* repository.hasStartedBatch(scope)).toBe(false);
		}),
	);

	test.effect(
		"projects batch results once while cancelling and preserves them through terminal cleanup",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				yield* session.transaction(repository.publishCapture(scope, capture));
				yield* session.transaction(repository.registerBatch(scope, batch, []));
				expect(yield* session.transaction(repository.registerBatch(scope, batch, []))).toBe(false);
				expect(yield* session.transaction(repository.startBatch(scope, batch.id))).toBe(true);
				expect(yield* session.transaction(repository.startBatch(scope, batch.id))).toBe(false);
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.registerBatch(scope, { ...batch, inputFingerprint: "changed" }, []),
						),
					))._tag,
				).toBe("Failure");
				expect(yield* repository.releaseCapture(scope, capture.id)).toBe(false);
				expect(yield* repository.cancelIngestion(scope)).toBe(true);
				expect(yield* repository.hasStartedBatch(scope)).toBe(true);
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.publishCapture(scope, { ...capture, ordinal: 1, id: "late" }),
						),
					))._tag,
				).toBe("Failure");
				const applied = { ...batch, summary, state: "applied" as const };
				expect(yield* session.transaction(repository.projectBatch(scope, applied))).toBe(true);
				expect(yield* session.transaction(repository.projectBatch(scope, applied))).toBe(false);
				expect(
					(yield* Effect.exit(
						session.transaction(repository.projectBatch(scope, { ...applied, summary: [] })),
					))._tag,
				).toBe("Failure");
				expect(
					yield* repository.settleIngestion({ scope, status: "completed", finishedAt: deadline }),
				).toBe(false);
				expect(
					yield* repository.settleIngestion({ scope, status: "cancelled", finishedAt: deadline }),
				).toBe(true);
				expect(yield* repository.releaseCapture(scope, capture.id)).toBe(true);
				expect(yield* repository.releaseCapture(scope, capture.id)).toBe(true);
				expect(yield* repository.getCapture(scope, capture.id)).toEqual({
					...capture,
					payload: null,
					state: "released",
				});
				expect(yield* repository.getIngestionRun(scope)).toMatchObject({
					summary,
					status: "cancelled",
				});
			}),
	);

	test.effect(
		"keeps source-unit activities monotonic and enforces run-local parent and capture references",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const other = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const activity = {
					id: "read",
					wait: null,
					completed: 1,
					batchId: null,
					parentId: null,
					exactTotal: null,
					kind: "reading" as const,
					state: "running" as const,
					lastAdvancedAt: acceptedAt.toISOString(),
					unit: { namespace: "plugin", key: "test.source-pages" },
				};
				yield* session.transaction(repository.putActivity(scope, activity));
				assertExitFails(
					yield* Effect.exit(
						session.transaction(
							repository.putActivity(scope, {
								...activity,
								unit: { key: "test.entries", namespace: "plugin" },
							}),
						),
					),
					new DbError({ message: "Activity identity or progress conflict" }),
				);
				expect(
					(yield* Effect.exit(
						session.transaction(repository.putActivity(scope, { ...activity, completed: 0 })),
					))._tag,
				).toBe("Failure");
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.putActivity(scope, { ...activity, completed: 2, exactTotal: 1 }),
						),
					))._tag,
				).toBe("Failure");
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.putActivity(other, { ...activity, id: "child", parentId: activity.id }),
						),
					))._tag,
				).toBe("Failure");
				yield* session.transaction(
					repository.putActivity(scope, { ...activity, completed: 2, exactTotal: 2 }),
				);
				yield* session.transaction(repository.publishCapture(scope, capture));
				assertExitFails(
					yield* Effect.exit(session.transaction(repository.registerBatch(other, batch, []))),
					new DbError({ message: "Batch capture is not published" }),
				);
				assertExitFails(
					yield* Effect.exit(
						session.transaction(
							repository.putActivity(scope, { ...activity, id: "for-batch", batchId: "missing" }),
						),
					),
					new DbError({ message: "Activity batch is unavailable" }),
				);
				expect(yield* repository.getIngestionRun(scope)).toMatchObject({
					activities: [{ ...activity, completed: 2, exactTotal: 2 }],
				});
				expect(yield* repository.deleteIngestionReport(scope)).toBe(false);
				yield* repository.cancelIngestion(scope);
				yield* repository.settleIngestion({ scope, status: "cancelled", finishedAt: deadline });
				yield* repository.releaseCapture(scope, capture.id);
				expect(yield* repository.releaseIngestionPins(scope)).toBe(true);
				expect(yield* repository.deleteIngestionReport(scope)).toBe(true);
				expect(yield* repository.getCapture(scope, capture.id)).toBeNull();
				expect(yield* repository.getIngestionRun(scope)).toBeNull();
			}),
	);

	test.effect(
		"keeps operation identity independent of batch identity and requires committed item evidence",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const outcome = {
					reason: null,
					recordKind: "event",
					result: "created" as const,
					operationId: "record-7:event-0",
					inputFingerprint: "operation-input",
					unit: { key: "test.entries", namespace: "plugin" },
					attribution: { sourceLabel: "Item", recordId: "record-7", sourceIdentifier: "source-id" },
				};
				expect(yield* session.transaction(repository.recordOutcome(scope, outcome))).toBe(true);
				expect(yield* session.transaction(repository.recordOutcome(scope, outcome))).toBe(false);
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.recordOutcome(scope, { ...outcome, inputFingerprint: "changed" }),
						),
					))._tag,
				).toBe("Failure");
				expect(
					(yield* repository.getOutcomes(scope, [outcome.operationId])).get(outcome.operationId),
				).toEqual(outcome);
				const issue = {
					recordKind: "event",
					id: "record-7:warning",
					severity: "warning" as const,
					operationId: outcome.operationId,
					attribution: outcome.attribution,
					reason: { key: null, code: "provider-unavailable" },
				};
				expect(yield* session.transaction(repository.recordIssue(scope, issue))).toBe(true);
				expect(yield* session.transaction(repository.recordIssue(scope, issue))).toBe(false);
				expect(yield* repository.listIssues({ scope, limit: 10 })).toEqual([{ data: issue }]);
				expect(yield* repository.listIssues({ scope, limit: 10, after: issue.id })).toEqual([]);
				const run = yield* repository.getIngestionRun(scope);
				assert(run);
				expect(run.summary).toEqual([]);
			}),
	);
	test.effect(
		"seals collected inputs while allowing prepared application captures and requires their applied batches",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const sourceCapture = { ...capture, ordinal: 64 };
				yield* session.transaction(repository.publishCapture(scope, sourceCapture));
				yield* session.transaction(repository.sealCollection(scope));
				expect(yield* repository.isIngestionApplied(scope)).toBe(true);
				const prepared = { ...sourceCapture, id: "prepared", phase: "application" as const };
				expect(yield* session.transaction(repository.publishCapture(scope, prepared))).toBe(true);
				expect(yield* repository.pageCaptures(scope, null, 100)).toEqual([{ data: sourceCapture }]);
				expect(yield* repository.isIngestionApplied(scope)).toBe(false);
				const preparedBatch = { ...batch, captureId: prepared.id };
				yield* session.transaction(repository.registerBatch(scope, preparedBatch, []));
				yield* session.transaction(
					repository.projectBatch(scope, { ...preparedBatch, state: "applied" }),
				);
				expect(yield* repository.isIngestionApplied(scope)).toBe(true);
			}),
	);
	test.effect(
		"arbitrates completed admission against rollback without replacing a retained pin",
		() =>
			Effect.gen(function* () {
				const scope = yield* blockedRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				yield* repository.releaseDelivery({ plan, pins, scope, now: acceptedAt });
				expect(yield* repository.claimAdmissionAbort(scope)).toBe(false);
				expect((yield* repository.getIngestionRun(scope))?.pins).toEqual(pins);
				const pending = yield* session.transaction(
					repository.createManualRun({
						userId,
						inputSummary: {},
						source: "fixture",
						admissionKey: null,
						pluginInstallationId: null,
					}),
				);
				const pendingScope = { ...scope, runId: pending.id };
				yield* session.transaction(repository.reserveIngestionPins(pendingScope, pins));
				expect(yield* repository.claimAdmissionAbort(pendingScope)).toBe(true);
				expect(yield* repository.pinIngestion({ plan, pins, scope: pendingScope })).toBe(false);
				expect(
					(yield* Effect.exit(
						session.transaction(repository.reserveIngestionPins(pendingScope, pins)),
					))._tag,
				).toBe("Failure");
			}),
	);
	test.effect(
		"keeps the first durable reservation across concurrent encrypted-byte proposals",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const proposal = {
					ordinal: 33,
					id: "envelope",
					checkpoint: null,
					recoveryBytes: "ZW5jcnlwdGVk",
					captureState: "sealed" as const,
					inputFingerprint: "same-plaintext",
					capturePhase: "collection" as const,
					payload: { byteSize: 9, locator: "original-object", checksum: "original-ciphertext" },
				};
				const values = yield* Effect.all(
					[
						session.transaction(repository.reservePayload(scope, proposal)),
						session.transaction(
							repository.reservePayload(scope, {
								...proposal,
								payload: {
									...proposal.payload,
									locator: "other-object",
									checksum: "other-ciphertext",
								},
							}),
						),
					],
					{ concurrency: 2 },
				);
				expect(values[0].payload).toEqual(values[1].payload);
				expect(yield* repository.listPayloadReservations(scope)).toHaveLength(1);
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.reservePayload(scope, {
								...proposal,
								inputFingerprint: "changed-plaintext",
							}),
						),
					))._tag,
				).toBe("Failure");
			}),
	);
	test.effect(
		"reuses the original Data submission under races and preserves changed-document conflict evidence",
		() =>
			Effect.gen(function* () {
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const input = {
					userId,
					integrationId,
					inputSummary: {},
					digest: "document",
					uploadTokenHash: null,
					accountUserId: userId,
					submissionKey: "same-data",
					payload: { byteSize: 10, checksum: "document", locator: "data-object" },
				};
				const admissions = yield* Effect.all(
					[
						session.transaction(
							repository.admitDataSubmission({
								...input,
								runId: ImportRunId.make(yield* randomUuid),
							}),
						),
						session.transaction(
							repository.admitDataSubmission({
								...input,
								runId: ImportRunId.make(yield* randomUuid),
							}),
						),
					],
					{ concurrency: 2 },
				);
				expect(admissions.filter((value) => value.created)).toHaveLength(1);
				expect(admissions[0].runId).toBe(admissions[1].runId);
				const changed = yield* session.transaction(
					repository.admitDataSubmission({
						...input,
						digest: "changed-document",
						runId: ImportRunId.make(yield* randomUuid),
					}),
				);
				expect(changed).toEqual({ created: false, digest: "document", runId: admissions[0].runId });
				const next = yield* session.transaction(
					repository.admitDataSubmission({
						...input,
						submissionKey: "new-data",
						runId: ImportRunId.make(yield* randomUuid),
					}),
				);
				expect(next.created).toBe(true);
				expect(next.runId).not.toBe(changed.runId);
			}),
	);
	test.effect("fences a reserved publication before dispatch when retirement wins", () =>
		Effect.gen(function* () {
			const scope = yield* runningRun();
			const repository = yield* ImportsRepository;
			const session = yield* DatabaseSession;
			const reservation = {
				ordinal: 64,
				checkpoint: null,
				id: "pending-page",
				recoveryBytes: "YQ==",
				captureState: "sealed" as const,
				inputFingerprint: "fingerprint",
				capturePhase: "collection" as const,
				payload: { byteSize: 1, locator: "owned", checksum: "checksum" },
			};
			yield* session.transaction(repository.reservePayload(scope, reservation));
			yield* session.transaction(repository.stopPayloadWrites(scope));
			expect(yield* repository.getPayloadReservation(scope, reservation.id)).toMatchObject({
				retiring: true,
				writeStarted: false,
			});
			expect(
				(yield* Effect.exit(
					session.transaction(repository.startPayloadWrite(scope, reservation.id)),
				))._tag,
			).toBe("Failure");
			expect(
				(yield* Effect.exit(session.transaction(repository.reservePayload(scope, reservation))))
					._tag,
			).toBe("Failure");
		}),
	);
	test.effect(
		"finds the run an admission key started, admitted once its plan is pinned, and keeps one per user, source and key",
		() =>
			Effect.gen(function* () {
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const start = (source: string, admissionKey: null | string) =>
					session.transaction(
						repository.createManualRun({
							userId,
							source,
							admissionKey,
							inputSummary: {},
							pluginInstallationId: null,
						}),
					);
				const find = repository.findRunByAdmissionKey({
					userId,
					source: "fixture",
					admissionKey: "part",
				});
				const run = yield* start("fixture", "part");
				expect(yield* find).toEqual({ id: run.id, admitted: false });
				expect(
					yield* repository.pinIngestion({ plan, pins, scope: { userId, runId: run.id } }),
				).toBe(true);
				expect(yield* find).toEqual({ id: run.id, admitted: true });
				expect(
					isUniqueConstraintError("import_run_admission_key_unique")(
						yield* Effect.flip(start("fixture", "part")),
					),
				).toBe(true);
				yield* start("other", "part");
				yield* start("fixture", null);
				yield* start("fixture", null);
				expect(
					yield* repository.findRunByAdmissionKey({
						userId,
						source: "fixture",
						admissionKey: "other-part",
					}),
				).toBeNull();
			}),
	);
});
