import { expect } from "bun:test";

import { EntityBadRequest } from "@ryot-io/contract/modules/entities/schemas";
import type { IngestionBatch } from "@ryot-io/contract/modules/imports/ingestion";
import { AutomationExecutionId } from "@ryot-io/contract/schema/brands";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import { buildDefinitionSnapshot } from "@ryot-io/definitions/snapshot";
import type { GenericImportChunk } from "@ryot-io/plugin-backend-sdk/imports";
import { it } from "@ryot-io/testing/effect-test";
import { Effect, Layer } from "effect";
import { WorkflowInstance } from "effect/workflow/WorkflowEngine";

import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { fakeCommit } from "#modules/changes/change-sets.test-support";
import { ChangeSets } from "#modules/changes/service";
import { CollectionsService } from "#modules/collections/service";
import { makeDefinitionRepositoryTestLayer } from "#modules/definitions/repository.test-support";
import { EntityImportWorkflowOperations } from "#modules/entities/providers/operations-workflow";
import { EntitiesRepository } from "#modules/entities/repository";
import {
	makeImportBatchRecorder,
	makeImportsRepositoryTestLayer,
} from "#modules/imports/repository.test-support";
import { makePluginRuntimeResolverTestLayer } from "#modules/plugins/catalog/runtime-resolver.test-support";
import type { ScriptPluginRevision } from "#modules/scripts/authorization/principal";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { JobQueue } from "#platform/jobs/queue";
import { TransientValues } from "#platform/transient-values";
import { workflowAccountsTestLayer } from "#testing/effect";
import {
	executeTestActivity,
	makeWorkflowEngineTestLayer,
} from "#testing/workflow-engine.test-support";

import { IngestionCaptures } from "./capture-service";
import { runGenericImportChunk } from "./generic-import-workflow";
import {
	ingestionTestDatabase,
	ingestionTestNow,
	ingestionTestRun,
	ingestionTestScope,
	ingestionTestSource,
} from "./ingestion.test-support";
import { IntegrationEventWrites } from "./integration-event-writes";
import type { ImportsRepository } from "./repository";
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
const domainCommand = {
	...command,
	writeContext: {
		providerId: null,
		contentHash: "hash",
		scriptSlug: "fixture",
		scriptId: ingestionTestSource.workflowScriptId,
		pluginRevision: ingestionTestSource.pluginRevision,
		metadata: { runtimeImports: [], kind: "workflow" as const },
		subject: { type: "user" as const, userId: ingestionTestScope.userId },
	},
};
const applyCase = (
	chunk: GenericImportChunk,
	cancelled = false,
	pluginRevision: ScriptPluginRevision = ingestionTestSource.pluginRevision,
) =>
	Effect.gen(function* () {
		const batches = new Map<string, IngestionBatch>();
		const { issues, methods, outcomes } = makeImportBatchRecorder(64);
		const registrations: string[][] = [];
		const starts: Parameters<ImportsRepository["Service"]["startBatch"]>[] = [];
		let definitionReads = 0;
		const dependencies = Layer.mergeAll(
			workflowAccountsTestLayer,
			ingestionTestDatabase(),
			Layer.mock(JobQueue)({}),
			Layer.mock(TransientValues)({}),
			Layer.mock(ChangeSets)({
				commit: fakeCommit(() =>
					Effect.fail(new EntityBadRequest({ reason: { code: "mutation-conflict" } })),
				),
			}),
			makePluginRuntimeResolverTestLayer({
				findPluginAvailableToUser: () =>
					Effect.succeed({
						id: "plugin-1",
						slug: "fixture",
						health: "ready",
						isHidden: false,
						scope: "system",
						ownerUserId: null,
						clientImports: [],
						healthReason: null,
						compiledHashes: {},
						contentHash: "hash",
						incompatibilityReason: null,
						manifest: fixtureManifest(),
						pluginRevisionId: "revision-1",
						installationId: "installation-1",
						pluginConfigRevisionId: "config-1",
						packageId: ingestionTestSource.pluginRevision.packageId,
					}),
			}),
			Layer.mock(ImportSourceStateStore)({
				load: () => Effect.succeed({ ...ingestionTestSource, files: {}, pluginRevision }),
			}),
			Layer.mock(EntityImportWorkflowOperations)({}),
			Layer.succeed(
				WorkflowInstance,
				WorkflowInstance.initial(ScriptExecutionWorkflow, "batch-owner"),
			),
			makeWorkflowEngineTestLayer({ activityExecute: executeTestActivity }),
			Layer.mock(IngestionCaptures)({
				read: () => Effect.succeed(Buffer.from(JSON.stringify(chunk))),
			}),
			makeImportsRepositoryTestLayer({
				...methods,
				recordTransferredEvents: () => Effect.void,
				getBatch: (_scope, id) => Effect.sync(() => batches.get(id) ?? null),
				startBatch: (...input) =>
					Effect.sync(() => {
						starts.push(input);
						return true;
					}),
				getIngestionRunControl: () =>
					Effect.succeed(ingestionTestRun({ status: cancelled ? "cancelling" : "running" })),
				projectBatch: (_scope, batch) =>
					Effect.sync(() => {
						batches.set(batch.id, batch);
						return true;
					}),
				registerBatch: (_scope, batch, ids) =>
					Effect.sync(() => {
						registrations.push([...ids]);
						batches.set(batch.id, batch);
						return true;
					}),
			}),
			makeDefinitionRepositoryTestLayer({
				getSnapshotForContext: () =>
					Effect.sync(() => {
						definitionReads++;
						return buildDefinitionSnapshot(kernelDefinitionSource());
					}),
			}),
			Layer.mock(EntitiesRepository)({}),
			Layer.mock(CollectionsService)({}),
		);
		const payload = {
			...ingestionTestScope,
			ordinal: 0,
			batchId: "batch",
			captureId: "capture",
			inputFingerprint: "fingerprint",
			artifactOwnerExecutionId: "run-1-import",
			command: {
				...domainCommand,
				writeContext: { ...domainCommand.writeContext, pluginRevision },
			},
		};
		const first = yield* runGenericImportChunk(payload).pipe(
			Effect.provideContext(
				yield* Layer.build(IntegrationEventWrites.layer.pipe(Layer.provideMerge(dependencies))),
			),
		);
		const replay = yield* runGenericImportChunk(payload).pipe(
			Effect.provideContext(
				yield* Layer.build(IntegrationEventWrites.layer.pipe(Layer.provideMerge(dependencies))),
			),
		);
		return { first, replay, issues, starts, batches, outcomes, registrations, definitionReads };
	});

it.effect("projects source failures once and reuses the applied projection on replay", () =>
	Effect.gen(function* () {
		const result = yield* applyCase({
			items: [],
			failures: [
				{
					itemIndex: 4,
					recordKind: "entry",
					sourceLabel: "Export",
					operationId: "entry-4",
					sourceIdentifier: "record-4",
					unit: { key: "test.entries" },
				},
				{
					itemIndex: 4,
					recordKind: "entry",
					sourceLabel: "Export",
					operationId: "entry-4-again",
					sourceIdentifier: "record-4",
					unit: { key: "test.entries" },
				},
			],
		});
		expect(result.first.summary).toEqual([
			{
				recordKind: "entry",
				unit: { key: "test.entries", namespace: "plugin-1" },
				counts: { created: 0, updated: 0, skipped: 0, unchanged: 0, unsuccessful: 2 },
			},
		]);
		expect(result.replay).toEqual(result.first);
		expect(result.registrations).toEqual([["entry-4", "entry-4-again"]]);
		expect(result.starts).toEqual([[ingestionTestScope, "batch"]]);
		expect([...result.outcomes.keys()]).toEqual(["entry-4", "entry-4-again"]);
		expect([...result.issues.keys()]).toEqual(["entry-4", "entry-4-again"]);
		expect(result.definitionReads).toBe(1);
		expect(result.first.issues[0]?.attribution).toEqual({
			recordId: "4",
			sourceLabel: "Export",
			sourceIdentifier: "record-4",
		});
	}),
);
it.effect("returns an empty applied batch without settling or sealing its root", () =>
	Effect.gen(function* () {
		const result = yield* applyCase({ items: [], failures: [] });
		expect(result.first).toEqual({ issues: [], summary: [], confirmed: [] });
		expect(result.batches.get("batch")?.state).toBe("applied");
	}),
);

it.effect("keeps original event attribution when its commit fails an item", () =>
	Effect.gen(function* () {
		const result = yield* applyCase({
			failures: [],
			items: [
				{
					itemIndex: 0,
					recordId: "group",
					relationships: [],
					sourceLabel: "Group",
					sourceIdentifier: "group",
					subjectEntityAlias: "subject",
					entities: [
						{
							properties: {},
							name: "Subject",
							alias: "subject",
							operationId: "support",
							entitySchemaSlug: "missing-schema",
						},
					],
					events: [
						{
							properties: {},
							operationId: "entry-1",
							entityAlias: "subject",
							eventSchemaSlug: "review",
							occurredAt: ingestionTestNow,
							outcome: { recordKind: "entry", unit: { key: "test.entries" } },
							attribution: {
								sourceLabel: "History",
								recordId: "original-entry",
								sourceIdentifier: "item/time",
							},
						},
					],
				},
			],
		});
		expect(result.first.summary).toEqual([
			{
				recordKind: "entry",
				unit: { key: "test.entries", namespace: "plugin-1" },
				counts: { created: 0, updated: 0, skipped: 0, unchanged: 0, unsuccessful: 1 },
			},
		]);
		expect(result.registrations).toEqual([["support", "entry-1"]]);
		expect(result.first.issues[0]?.attribution?.recordId).toBe("original-entry");
		expect(result.first.confirmed).toEqual([]);
	}),
);
