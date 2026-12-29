import { expect } from "bun:test";

import { BunCrypto, BunServices } from "@effect/platform-bun";
import { testPluginPackageId } from "@ryot-io/contract/testing";
import { layer } from "@ryot-io/testing/effect-test";
import { and, eq, sql } from "drizzle-orm";
import { DateTime, Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";

import { DatabaseSession } from "#platform/db/session";
import { WorkflowEngineStore } from "#platform/workflow/engine-store";
import type { WorkflowIdentity } from "#platform/workflow/identity";
import { user } from "#schema/tables/auth";
import { plugin } from "#schema/tables/core";
import { importRun } from "#schema/tables/imports";
import { pluginCronSlot } from "#schema/tables/plugin-crons";
import { workflowExecution } from "#schema/tables/workflow-executions";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { makeWorkflowGarbageCollectionRepository } from "./workflow-repository";
import { collectExpiredWorkflows } from "./workflows";

const admit = Effect.fnUntraced(function* (identity: WorkflowIdentity, parent?: WorkflowIdentity) {
	return yield* (yield* WorkflowEngineStore).admit({
		parent,
		identity,
		account: undefined,
		payload: { input: identity.executionId },
	});
});

const finish = Effect.fnUntraced(function* (identity: WorkflowIdentity, succeeded: boolean) {
	yield* (yield* WorkflowEngineStore).complete({
		identity,
		succeeded,
		result: { _tag: "Complete" },
		completedAt: DateTime.toDate(yield* DateTime.now),
	});
});

const write = Effect.fnUntraced(function* (
	identity: WorkflowIdentity,
	kind: "clock" | "activity" | "deferred",
	name: string,
) {
	return yield* (yield* WorkflowEngineStore).writeStep({
		kind,
		name,
		identity,
		attempt: 0,
		exit: kind === "clock" ? undefined : { _tag: "Success" },
		...(kind === "clock"
			? { fireAt: DateTime.toDate(DateTime.makeUnsafe("2000-01-01T00:00:00Z")) }
			: {}),
	});
});

const storedRow = Effect.fnUntraced(function* (identity: WorkflowIdentity) {
	const [row] = yield* (yield* DatabaseSession).run((db) =>
		db
			.select()
			.from(workflowExecution)
			.where(
				and(
					eq(workflowExecution.workflowName, identity.workflowName),
					eq(workflowExecution.executionId, identity.executionId),
				),
			),
	);
	return row;
});

const stepCount = Effect.fnUntraced(function* (identity: WorkflowIdentity) {
	const [row] = yield* (yield* DatabaseSession).run((db) =>
		db.execute<{ steps: number }>(
			sql`select count(*)::integer as steps from workflow_step
			where workflow_name = ${identity.workflowName} and execution_id = ${identity.executionId}`,
			"objects",
		),
	);
	return row?.steps;
});

const collectorLayer = WorkflowEngineStore.layer.pipe(
	Layer.provideMerge(isolatedDatabaseLayer("workflow_gc")),
	Layer.provide(BunServices.layer),
);

layer(
	Layer.provideMerge(
		Layer.effectContext(TestClock.withLive(Layer.build(collectorLayer))),
		BunCrypto.layerSecureRandom,
	),
)((test) => {
	test.effect("deletes a tree's records together 30 days after they were cleared", () =>
		Effect.gen(function* () {
			yield* TestClock.setTime(Date.parse("2026-09-01T00:00:00Z"));
			const parent = { executionId: "record-parent", workflowName: "ParentWorkflow" };
			const child = { executionId: "record-child", workflowName: "ChildWorkflow" };
			yield* admit(parent);
			yield* admit(child, parent);
			yield* finish(child, false);
			yield* finish(parent, true);
			yield* TestClock.adjust("24 hours");
			yield* collectExpiredWorkflows();
			yield* TestClock.adjust("29 days");
			expect(yield* collectExpiredWorkflows()).toMatchObject({ deletedTrees: 0 });
			const session = yield* DatabaseSession;
			const clearChild = (at: Date) =>
				session.run((db) =>
					db
						.update(workflowExecution)
						.set({ clearedAt: at })
						.where(eq(workflowExecution.executionId, child.executionId)),
				);
			yield* clearChild(DateTime.toDate(yield* DateTime.now));
			yield* TestClock.adjust("1 day");
			expect(yield* collectExpiredWorkflows()).toMatchObject({ deletedTrees: 0 });
			expect(yield* storedRow(parent)).toBeDefined();
			yield* TestClock.adjust("29 days");
			expect(yield* collectExpiredWorkflows()).toMatchObject({ deletedTrees: 1 });
			expect(yield* storedRow(parent)).toBeUndefined();
			expect(yield* storedRow(child)).toBeUndefined();
		}),
	);

	test.effect("keeps the records an open import or a claimed cron slot still asks about", () =>
		Effect.gen(function* () {
			yield* TestClock.setTime(Date.parse("2026-01-01T00:00:00Z"));
			const slot = DateTime.toDate(DateTime.makeUnsafe("2026-01-01T00:00:00.123Z"));
			const identities = [
				{ executionId: "open-import", workflowName: "ProcessImportRunWorkflow" },
				{ executionId: "open-integration", workflowName: "ProcessIntegrationRunWorkflow" },
				{ executionId: `cron-${slot.getTime()}`, workflowName: "ScriptExecutionWorkflow" },
				{ executionId: "ended-import", workflowName: "ProcessImportRunWorkflow" },
			];
			for (const identity of identities) {
				yield* admit(identity);
				yield* finish(identity, false);
			}
			const session = yield* DatabaseSession;
			yield* session.run((db) =>
				db.insert(user).values({ id: "owner", name: "Owner", email: "owner@example.test" }),
			);
			yield* session.run((db) =>
				db.insert(importRun).values([
					{ userId: "owner", source: "fixture", id: "open-import", status: "running" },
					{ userId: "owner", source: "fixture", status: "pending", id: "open-integration" },
					{ userId: "owner", status: "failed", source: "fixture", id: "ended-import" },
				]),
			);
			yield* session.run((db) =>
				db
					.insert(plugin)
					.values({ id: "cron-plugin", status: "inactive", packageId: testPluginPackageId() }),
			);
			yield* session.run((db) =>
				db
					.insert(pluginCronSlot)
					.values({ slot, pending: true, target: "cron-", pluginId: "cron-plugin" }),
			);
			yield* TestClock.adjust("24 hours");
			yield* collectExpiredWorkflows();
			yield* TestClock.adjust("30 days");
			const now = DateTime.toDate(yield* DateTime.now);
			const { deleteTrees } = yield* makeWorkflowGarbageCollectionRepository;
			// The kept trees are cleared first, so a limit taken before leaving them out deletes nothing.
			expect(yield* deleteTrees(now, 1)).toBe(1);
			expect(yield* deleteTrees(now, 10)).toBe(0);
			expect(
				yield* Effect.forEach(identities, (identity) =>
					Effect.map(storedRow(identity), (row) => row !== undefined),
				),
			).toEqual([true, true, true, false]);

			yield* session.run((db) => db.update(importRun).set({ status: "failed" }));
			yield* session.run((db) => db.update(pluginCronSlot).set({ pending: false }));
			expect(yield* deleteTrees(now, 10)).toBe(3);
		}),
	);

	test.effect("drops the steps of a run that succeeds and clears the rest after 24 hours", () =>
		Effect.gen(function* () {
			yield* TestClock.setTime(Date.parse("2026-10-02T00:00:00Z"));
			const identity = { executionId: "success", workflowName: "SuccessWorkflow" };
			yield* admit(identity);
			yield* write(identity, "activity", "load");
			yield* write(identity, "deferred", "signal");
			yield* (yield* WorkflowEngineStore).saveCheckpoint(identity, { offset: 2 }, "completed/");
			yield* finish(identity, true);
			expect(yield* stepCount(identity)).toBe(0);
			expect(yield* write(identity, "deferred", "late")).toEqual({
				written: false,
				admitted: true,
				rootExpired: false,
			});
			yield* TestClock.adjust("23 hours");
			expect(yield* collectExpiredWorkflows()).toMatchObject({
				expiredTrees: 0,
				clearedExecutions: 0,
			});
			expect((yield* storedRow(identity))?.checkpoint).toEqual({ offset: 2 });
			yield* TestClock.adjust("1 hour");
			expect(yield* collectExpiredWorkflows()).toMatchObject({
				more: false,
				expiredTrees: 1,
				clearedExecutions: 1,
			});
			expect(yield* stepCount(identity)).toBe(0);
			expect(yield* write(identity, "deferred", "late")).toMatchObject({
				written: false,
				rootExpired: true,
			});
			const resubmitted = yield* admit(identity);
			expect(resubmitted.inserted).toBe(false);
			expect(resubmitted.row?.rootExpired).toBe(true);
			const row = yield* storedRow(identity);
			expect(row).toMatchObject({
				result: null,
				payload: null,
				checkpoint: null,
				status: "succeeded",
			});
			expect(row?.expiredAt?.toISOString()).toBe("2026-10-03T00:00:00.000Z");
			expect(row?.clearedAt?.toISOString()).toBe("2026-10-03T00:00:00.000Z");
		}),
	);

	test.effect(
		"keeps completed children while a parent is active and starts TTL at tree completion",
		() =>
			Effect.gen(function* () {
				yield* TestClock.setTime(Date.parse("2026-10-10T00:00:00Z"));
				const parent = { executionId: "parent", workflowName: "ParentWorkflow" };
				const child = { executionId: "child", workflowName: "ChildWorkflow" };
				yield* admit(parent);
				yield* admit(child, parent);
				yield* finish(child, true);
				yield* TestClock.adjust("8 days");
				expect(yield* collectExpiredWorkflows()).toMatchObject({
					expiredTrees: 0,
					clearedExecutions: 0,
				});
				yield* finish(parent, true);
				expect(yield* collectExpiredWorkflows()).toMatchObject({
					expiredTrees: 0,
					clearedExecutions: 0,
				});
				yield* TestClock.adjust("24 hours");
				expect(yield* collectExpiredWorkflows()).toMatchObject({
					expiredTrees: 1,
					clearedExecutions: 2,
				});
			}),
	);

	test.effect("keeps the steps of a failed run for 24 hours", () =>
		Effect.gen(function* () {
			yield* TestClock.setTime(Date.parse("2026-11-01T00:00:00Z"));
			const identity = { executionId: "failure", workflowName: "FailedWorkflow" };
			yield* admit(identity);
			yield* write(identity, "activity", "load");
			yield* finish(identity, false);
			yield* TestClock.adjust("23 hours");
			yield* collectExpiredWorkflows();
			expect(yield* stepCount(identity)).toBe(1);
			yield* TestClock.adjust("1 hour");
			yield* collectExpiredWorkflows();
			expect(yield* stepCount(identity)).toBe(0);
		}),
	);

	test.effect("drops a step whose write waited for the run to succeed", () =>
		Effect.gen(function* () {
			const identity = { executionId: "write-race", workflowName: "RaceWorkflow" };
			yield* admit(identity);
			const session = yield* DatabaseSession;
			const finished = yield* Deferred.make<void>();
			const release = yield* Deferred.make<void>();
			const finishing = yield* Effect.forkScoped(
				session.transaction(
					Effect.gen(function* () {
						yield* finish(identity, true);
						yield* Deferred.succeed(finished, undefined);
						yield* Deferred.await(release);
					}),
				),
			);
			yield* Deferred.await(finished);
			const writing = yield* Effect.forkScoped(write(identity, "deferred", "late"));
			yield* TestClock.withLive(Effect.sleep("200 millis"));
			expect(writing.pollUnsafe()).toBeUndefined();
			yield* Deferred.succeed(release, undefined);
			yield* Fiber.join(finishing);
			expect(yield* Fiber.join(writing)).toMatchObject({ written: false, admitted: true });
			expect(yield* stepCount(identity)).toBe(0);
			yield* TestClock.adjust("24 hours");
			yield* collectExpiredWorkflows();
		}),
	);

	test.effect("does not collect a successful root while a discarded child remains active", () =>
		Effect.gen(function* () {
			yield* TestClock.setTime(Date.parse("2026-12-01T00:00:00Z"));
			const parent = { executionId: "discard-parent", workflowName: "ParentWorkflow" };
			const child = { executionId: "discard-child", workflowName: "ChildWorkflow" };
			yield* admit(parent);
			yield* admit(child, parent);
			yield* finish(parent, true);
			yield* TestClock.adjust("8 days");
			expect(yield* collectExpiredWorkflows()).toMatchObject({
				expiredTrees: 0,
				clearedExecutions: 0,
			});
			yield* finish(child, true);
			yield* TestClock.adjust("24 hours");
			expect(yield* collectExpiredWorkflows()).toMatchObject({
				expiredTrees: 1,
				clearedExecutions: 2,
			});
		}),
	);

	test.effect("collects a tree whose execution completed with a durable clock still armed", () =>
		Effect.gen(function* () {
			yield* TestClock.setTime(Date.parse("2027-01-01T00:00:00Z"));
			const identity = { executionId: "pending-clock", workflowName: "PendingWorkflow" };
			yield* admit(identity);
			yield* write(identity, "activity", "work");
			yield* write(identity, "clock", "sleep");
			yield* finish(identity, false);
			expect(yield* stepCount(identity)).toBe(1);
			yield* TestClock.adjust("24 hours");
			expect(yield* collectExpiredWorkflows()).toMatchObject({
				expiredTrees: 1,
				clearedExecutions: 1,
			});
			expect(yield* stepCount(identity)).toBe(0);
		}),
	);

	test.effect("serializes child admission with tree expiry", () =>
		Effect.gen(function* () {
			yield* TestClock.setTime(Date.parse("2027-03-01T00:00:00Z"));
			const root = { executionId: "race-root", workflowName: "RaceRootWorkflow" };
			const child = { executionId: "race-child", workflowName: "RaceChildWorkflow" };
			yield* admit(root);
			yield* finish(root, true);
			yield* TestClock.adjust("24 hours");
			const session = yield* DatabaseSession;
			const repository = yield* makeWorkflowGarbageCollectionRepository;
			const expired = yield* Deferred.make<number>();
			const release = yield* Deferred.make<void>();
			const expiry = yield* Effect.forkScoped(
				session.transaction(
					Effect.gen(function* () {
						const now = DateTime.toDate(yield* DateTime.now);
						yield* Deferred.succeed(expired, yield* repository.expireTrees(now, 10));
						yield* Deferred.await(release);
					}),
				),
			);
			expect(yield* Deferred.await(expired)).toBe(1);
			const admission = yield* Effect.forkScoped(admit(child, root));
			yield* TestClock.withLive(Effect.sleep("200 millis"));
			expect(admission.pollUnsafe()).toBeUndefined();
			yield* Deferred.succeed(release, undefined);
			yield* Fiber.join(expiry);
			const admitted = yield* Fiber.join(admission);
			expect(admitted).toEqual({ row: undefined, inserted: false, rejected: false });
		}),
	);

	test.effect("keeps a child in its first tree and admits nothing under a missing parent", () =>
		Effect.gen(function* () {
			yield* TestClock.setTime(Date.parse("2027-06-01T00:00:00Z"));
			const first = { executionId: "first-root", workflowName: "RootWorkflow" };
			const second = { executionId: "second-root", workflowName: "RootWorkflow" };
			const child = { executionId: "shared-child", workflowName: "ChildWorkflow" };
			yield* admit(first);
			yield* admit(second);
			yield* admit(child, first);
			expect((yield* admit(child, second)).row?.rootExecutionId).toBe(first.executionId);
			const orphan = { executionId: "orphan", workflowName: "ChildWorkflow" };
			const missing = { workflowName: "RootWorkflow", executionId: "missing-parent" };
			expect(yield* admit(orphan, missing)).toEqual({
				row: undefined,
				inserted: false,
				rejected: false,
			});
			expect(yield* write(orphan, "deferred", "signal")).toMatchObject({
				written: false,
				admitted: false,
			});
		}),
	);
});
