import { describe, expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import { AutomationTriggerId, SignalSchemaSlug } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { withLayer } from "@ryot-io/testing/effect-test";
import { asc } from "drizzle-orm";
import { DateTime, Effect, Layer } from "effect";

import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import { ScriptGarbageCollector } from "#modules/plugins/packages/script-garbage-collector";
import { ScriptRunRepository } from "#modules/scripts/history/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { makeAutomationRetention } from "./retention";
import { makeAutomationTriggerRepository } from "./trigger-repository";

const now = new Date("2026-09-16T00:00:00.000Z");
const old = new Date("2026-08-01T00:00:00.000Z");
const recent = new Date("2026-09-01T00:00:00.000Z");
const expired = new Date("2026-08-08T00:00:00.000Z");
const unexpiredUntil = new Date("2026-09-20T00:00:00.000Z");

const payload = {
	properties: {},
	actorUserId: null,
	operation: "emit" as const,
	signalSchemaPluginId: null,
	category: "signal" as const,
	resource: "signal" as const,
	signalSchemaSlug: SignalSchemaSlug.make("fixture.signal"),
};

const run = (input: {
	id: string;
	queuedAt: Date;
	triggerId: string;
	finishedAt?: Date;
	artifactsExpireAt: Date;
	status: "queued" | "failed" | "running" | "succeeded";
}) => ({
	...input,
	hookSlug: input.id,
	hookName: input.id,
	scriptContentHash: "hash",
	kind: "after-hook" as const,
	scriptSlug: "kernel.fixture",
	sandboxScriptId: "kernel-script",
	startedAt: input.status === "running" ? input.queuedAt : null,
});

const workflowRun = (id: string, status: "running" | "succeeded") => ({
	id,
	status,
	queuedAt: old,
	startedAt: old,
	artifactsExpireAt: old,
	kind: "workflow" as const,
	scriptContentHash: "hash",
	scriptSlug: "kernel.fixture",
	finishedAt: status === "running" ? null : old,
	sandboxScriptId: status === "running" ? "kernel-script" : null,
});

const retentionLayer = Layer.mergeAll(
	Layer.succeed(ScriptGarbageCollector, { collect: () => Effect.succeed({ removedCount: 0 }) }),
	makeAppConfigLayer(),
	ScriptRunRepository.layer,
).pipe(Layer.provideMerge(revisionDatabaseLayer));

const harness = withLayer(retentionLayer);

describe("AutomationRetention", () => {
	harness.effect(
		"prunes day-old payloads, expired artifacts and history, fails and deletes a run whose job is gone, without touching queued or unexpired runs",
		() =>
			Effect.gen(function* () {
				yield* (yield* DatabaseSession).run((db) =>
					Effect.gen(function* () {
						yield* db
							.insert(tables.sandboxScript)
							.values({
								name: "Kernel",
								source: "source",
								id: "kernel-script",
								contentHash: "hash",
								compiledCode: "code",
								slug: "kernel.fixture",
								metadata: { kind: "automation", runtimeImports: [] },
							});
						yield* db
							.insert(tables.automationTrigger)
							.values(
								["shared", "queued", "running", "unexpired", "orphan"].map((id) => ({
									id,
									payload,
									depth: 0,
									createdAt: old,
									occurredAt: old,
									source: "api" as const,
									operation: "emit" as const,
									category: "signal" as const,
									lane: "interactive" as const,
									executionId: `execution-${id}`,
									resourceKind: "signal" as const,
									initiatorKind: "system" as const,
									rootExecutionId: `execution-${id}`,
								})),
							);
						yield* db.insert(tables.automationTriggerRecipient).values([
							{ userId: "owner", triggerId: "shared" },
							{ userId: "recipient", triggerId: "shared" },
							{ userId: "owner", triggerId: "orphan" },
						]);
						yield* db
							.insert(tables.scriptRun)
							.values([
								run({
									id: "old-run",
									queuedAt: old,
									status: "succeeded",
									triggerId: "shared",
									artifactsExpireAt: expired,
								}),
								run({
									id: "recent-run",
									queuedAt: recent,
									finishedAt: recent,
									status: "succeeded",
									triggerId: "shared",
									artifactsExpireAt: expired,
								}),
								run({
									queuedAt: old,
									id: "queued-run",
									status: "queued",
									triggerId: "queued",
									artifactsExpireAt: expired,
								}),
								run({
									queuedAt: old,
									status: "failed",
									id: "unexpired-run",
									triggerId: "unexpired",
									artifactsExpireAt: unexpiredUntil,
									finishedAt: DateTime.toDateUtc(DateTime.makeUnsafe("2026-09-15T01:00:00.000Z")),
								}),
								run({
									queuedAt: old,
									id: "running-run",
									status: "running",
									triggerId: "running",
									artifactsExpireAt: expired,
								}),
							]);
						yield* db
							.insert(tables.job)
							.values({
								attempts: 0,
								priority: 1,
								payload: {},
								backoffMs: 1,
								maxAttempts: 1,
								maxBackoffMs: 1,
								id: "queued-run",
								status: "queued",
								key: "queued-run",
								kind: "script-run",
							});

						const retention = yield* makeAutomationRetention;
						const results = [
							yield* retention.runBatch(now, 1),
							yield* retention.runBatch(now, 1),
						] as const;

						expect(results).toMatchObject([
							{
								more: true,
								deletedRuns: 1,
								failedOrphans: 1,
								prunedTriggers: 1,
								deletedTriggers: 1,
								clearedScriptPins: 1,
							},
							{
								more: true,
								deletedRuns: 1,
								failedOrphans: 0,
								prunedTriggers: 1,
								deletedTriggers: 1,
								clearedScriptPins: 1,
							},
						]);
						expect(
							(yield* db.select().from(tables.scriptRun).orderBy(asc(tables.scriptRun.id))).map(
								({ id, sandboxScriptId }) => ({ id, sandboxScriptId }),
							),
						).toEqual([
							{ id: "queued-run", sandboxScriptId: "kernel-script" },
							{ id: "recent-run", sandboxScriptId: null },
							{ id: "unexpired-run", sandboxScriptId: "kernel-script" },
						]);
						expect(yield* db.select().from(tables.automationTriggerRecipient)).toEqual([
							{ userId: "owner", triggerId: "shared" },
							{ userId: "recipient", triggerId: "shared" },
						]);
						const triggers = yield* db
							.select()
							.from(tables.automationTrigger)
							.orderBy(asc(tables.automationTrigger.id));
						expect(triggers.map(({ id, payloadPrunedAt }) => ({ id, payloadPrunedAt }))).toEqual([
							{ id: "queued", payloadPrunedAt: null },
							{ id: "shared", payloadPrunedAt: now },
							{ id: "unexpired", payloadPrunedAt: null },
						]);
						const repository = yield* makeAutomationTriggerRepository;
						const cleared = yield* repository.findById(AutomationTriggerId.make("shared"));
						assert(cleared);
						const repeated = { ...cleared, payload, payloadPrunedAt: null };
						expect(yield* repository.insert(repeated)).toEqual(cleared);
						assertExitFails(
							yield* Effect.exit(
								repository.insert({
									...repeated,
									payload: { ...payload, properties: { value: "different" } },
								}),
							),
							new DbError({ message: "Automation trigger identity conflict: shared" }),
						);
					}),
				);
			}),
	);
	harness.effect(
		"deletes a settled or orphaned workflow run and keeps one whose execution is active",
		() =>
			Effect.gen(function* () {
				yield* (yield* DatabaseSession).run((db) =>
					Effect.gen(function* () {
						yield* db
							.insert(tables.sandboxScript)
							.values({
								name: "Kernel",
								source: "source",
								id: "kernel-script",
								contentHash: "hash",
								compiledCode: "code",
								slug: "kernel.fixture",
								metadata: { kind: "workflow", runtimeImports: [] },
							});
						yield* db
							.insert(tables.scriptRun)
							.values([
								workflowRun("live-workflow", "running"),
								workflowRun("orphaned-workflow", "running"),
								workflowRun("settled-workflow", "succeeded"),
							]);
						yield* db
							.insert(tables.workflowExecution)
							.values({
								status: "active",
								executionId: "live-workflow",
								rootExecutionId: "live-workflow",
								workflowName: "ScriptExecutionWorkflow",
								rootWorkflowName: "ScriptExecutionWorkflow",
							});
						expect(yield* (yield* makeAutomationRetention).runBatch(now, 10)).toMatchObject({
							more: false,
							deletedRuns: 2,
						});
						expect(yield* db.select({ id: tables.scriptRun.id }).from(tables.scriptRun)).toEqual([
							{ id: "live-workflow" },
						]);
					}),
				);
			}),
	);
});
