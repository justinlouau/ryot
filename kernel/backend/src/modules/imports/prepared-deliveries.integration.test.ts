import { expect } from "bun:test";

import { SandboxRunError } from "@ryot-io/contract/errors";
import type { LifecycleCommand } from "@ryot-io/contract/modules/automations/lifecycle";
import { ImportRunId, IntegrationId, UserId } from "@ryot-io/contract/schema/brands";
import { manifestCatalogs, testPluginPackageId } from "@ryot-io/contract/testing";
import {
	type GenericImportChunk,
	genericImportChunkSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import { assert } from "@ryot-io/testing/assert";
import { layer } from "@ryot-io/testing/effect-test";
import { Context, Effect, Layer, Schema } from "effect";
import { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import { findRevisionScriptForSession } from "#modules/plugins/catalog/runtime-resolver";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import type { ScriptCall } from "#modules/scripts/executions/calls";
import { scriptCallResult, scriptCallsLayer } from "#modules/scripts/executions/calls.test-support";
import {
	sandboxExecutionFailure,
	type SandboxExecutionResult,
} from "#modules/scripts/executions/result";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import { makeWorkflowEngine } from "#testing/effect";
import { executeTestActivity } from "#testing/workflow-engine.test-support";

import { IngestionCaptures } from "./capture-service";
import { GenericImportChunks } from "./generic-import-workflow";
import { ingestionTestNow, ingestionTestState } from "./ingestion.test-support";
import { PreparedDeliveries } from "./prepared-deliveries";
import { makeImportsRepositoryTestLayer } from "./repository.test-support";
import { ImportSourceStateStore } from "./runtime/source-state-store";

const userId = UserId.make("owner");
const integrationId = IntegrationId.make("integration-1");
const packageId = testPluginPackageId();
const runId = ImportRunId.make("run");
const receivedAt: LifecycleCommand["occurredAt"] = ingestionTestNow;
const plan = { selection: {}, operation: "fixture.workflow" };
const decodeChunk = Schema.decodeEffect(Schema.fromJsonString(genericImportChunkSchema));
const empty: GenericImportChunk = { items: [], failures: [] };
const chunk: GenericImportChunk = {
	items: [],
	failures: [
		{
			itemIndex: 0,
			recordKind: "record",
			sourceLabel: "Record",
			operationId: "operation",
			sourceIdentifier: "record",
			unit: { key: "test.records" },
		},
	],
};

const install = (version: string, prepare?: string) => {
	const plugin = revisionPackage("fixture", version, "fixture-entity", packageId);
	const manifest = {
		...plugin.manifest,
		integrationProviders: [
			{
				slug: "fixture",
				lot: "sink" as const,
				name: { key: "test.sink" },
				settingsSchema: { fields: {} },
				scriptSlug: "fixture.workflow",
				description: { key: "test.sink" },
				...(prepare === undefined ? {} : { prepare }),
			},
		],
	};
	return Effect.gen(function* () {
		const { revisionId } = yield* installRevisionPackage({
			...plugin,
			manifest,
			recordedManifest: manifest,
			catalogs: manifestCatalogs(manifest),
		});
		const script = yield* findRevisionScriptForSession(yield* DatabaseSession)(
			revisionId,
			"fixture.workflow",
		);
		assert(script);
		const principal = yield* (yield* SandboxRepository).pinnedPrincipal(script.id, {
			userId,
			type: "user",
		});
		assert(principal?.pluginRevision);
		return principal.pluginRevision;
	});
};

const deliveryCase = (
	pluginRevision: Effect.Success<ReturnType<typeof install>>,
	options: { byteSize?: number; result?: SandboxExecutionResult } = {},
) =>
	Effect.gen(function* () {
		const calls: ScriptCall[] = [];
		const steps: unknown[] = [];
		const payload = { locator: "locator", checksum: "checksum", byteSize: options.byteSize ?? 10 };
		const dependencies = Layer.mergeAll(
			scriptCallsLayer((call) =>
				Effect.sync(() => {
					calls.push(call);
					return (
						options.result ?? scriptCallResult({ output: { prepared: { chunk, issues: [] } } })
					);
				}),
			),
			Layer.mock(GenericImportChunks)({
				apply: (applied) =>
					Effect.sync(() => {
						steps.push(applied);
						return { issues: [], summary: [], confirmed: [] };
					}),
			}),
			Layer.mock(IngestionCaptures)({
				publish: ({ id, bytes, phase, state, ordinal, checkpoint }) =>
					decodeChunk(new TextDecoder().decode(bytes)).pipe(
						Effect.orDie,
						Effect.map((captured) => {
							steps.push(captured);
							return { id, phase, state, ordinal, payload, checkpoint };
						}),
					),
			}),
			Layer.mock(ImportSourceStateStore)({
				loadEnvelope: () => Effect.succeed({ rawBody: "body", contentType: "text/plain" }),
			}),
			makeImportsRepositoryTestLayer({
				sealCollection: () => Effect.sync(() => void steps.push("sealed")),
				getIntegrationInput: () =>
					Effect.succeed({
						lot: "sink",
						envelope: {
							payload,
							ordinal: 33,
							state: "sealed",
							checkpoint: null,
							phase: "collection",
							id: "admitted-envelope",
						},
					}),
			}),
		);
		const deliveries = yield* Layer.build(
			PreparedDeliveries.layer.pipe(Layer.provide(dependencies)),
		).pipe(Effect.map(Context.get(PreparedDeliveries)));
		const issues = yield* deliveries
			.run({
				plan,
				receivedAt,
				integrationId,
				scope: { runId, userId },
				artifactOwnerExecutionId: `${runId}-import`,
				state: { ...ingestionTestState, pluginRevision, source: "fixture" },
			})
			.pipe(
				Effect.provideService(
					WorkflowInstance,
					WorkflowInstance.initial(ScriptExecutionWorkflow, runId),
				),
				Effect.provideService(
					WorkflowEngine,
					makeWorkflowEngine({ activityExecute: executeTestActivity }),
				),
			);
		return { calls, steps, issues };
	});

layer(revisionDatabaseLayer)((test) => {
	test.effect("saves what the pinned plugin's operation answers, as the integration", () =>
		Effect.gen(function* () {
			const pinned = yield* install("v1", "fixture.task");
			yield* install("v2");
			const { calls, steps, issues } = yield* deliveryCase(pinned);
			expect(calls.map(({ input }) => input)).toEqual([
				{ plan, runId, receivedAt, rawBody: "body", contentType: "text/plain" },
			]);
			expect(calls[0]?.principal).toMatchObject({
				scriptSlug: "fixture.task",
				pluginRevision: { revisionId: pinned.revisionId },
				subject: { userId, integrationId, integrationRunId: runId },
			});
			expect(steps).toMatchObject([
				chunk,
				{
					runId,
					integrationId,
					inputFingerprint: "checksum",
					artifactOwnerExecutionId: `${runId}-import`,
					command: {
						occurredAt: receivedAt,
						writeContext: { scriptSlug: "fixture.task" },
						causation: { integrationId, importRunId: runId, source: "integration" },
					},
				},
				"sealed",
			]);
			expect(issues).toEqual([]);
		}),
	);

	test.effect("finishes a delivery with nothing to save without writing", () =>
		Effect.gen(function* () {
			const installed = yield* install("v1", "fixture.task");
			const result = scriptCallResult({ output: { prepared: { issues: [], chunk: empty } } });
			expect(yield* deliveryCase(installed, { result })).toMatchObject({
				issues: [],
				steps: ["sealed"],
			});
		}),
	);

	test.effect("leaves the delivery to its workflow without an operation or an answer", () =>
		Effect.gen(function* () {
			const undeclared = yield* deliveryCase(yield* install("v2"));
			expect(undeclared).toEqual({ calls: [], steps: [], issues: null });
			const installed = yield* install("v1", "fixture.task");
			const large = yield* deliveryCase(installed, { byteSize: 1024 * 1024 + 1 });
			expect(large).toEqual({ calls: [], steps: [], issues: null });
			for (const result of [
				scriptCallResult({ output: { prepared: null } }),
				sandboxExecutionFailure(
					new SandboxRunError({ kind: "script-failure", message: "unavailable" }),
				),
			]) {
				const left = yield* deliveryCase(installed, { result });
				expect(left.calls).toHaveLength(1);
				expect({ steps: left.steps, issues: left.issues }).toEqual({ steps: [], issues: null });
			}
		}),
	);
});
