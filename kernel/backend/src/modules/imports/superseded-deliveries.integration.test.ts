import { expect } from "bun:test";

import { SandboxRunError } from "@ryot-io/contract/errors";
import { ImportRunId, IntegrationId, UserId } from "@ryot-io/contract/schema/brands";
import { manifestCatalogs, testPluginPackageId } from "@ryot-io/contract/testing";
import { layer } from "@ryot-io/testing/effect-test";
import { Context, Effect, Layer } from "effect";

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
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import { IngestionExecution } from "./execution-service";
import { ingestionTestState } from "./ingestion.test-support";
import { makeImportsRepositoryTestLayer } from "./repository.test-support";
import { ImportSourceStateStore } from "./runtime/source-state-store";
import { SupersededDeliveries } from "./superseded-deliveries";

const userId = UserId.make("owner");
const integrationId = IntegrationId.make("integration-1");
const packageId = testPluginPackageId();
const KIB = 1024;
const limits = { minimumProgress: 2, maximumProgress: 80 };

const shown = (id: string) => ({ id, rawBody: id, contentType: "text/plain", ...limits });

const install = (version: string, supersede?: string) => {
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
				...(supersede === undefined ? {} : { supersede }),
			},
		],
	};
	return installRevisionPackage({
		...plugin,
		manifest,
		recordedManifest: manifest,
		catalogs: manifestCatalogs(manifest),
	});
};

const dropCase = (options: {
	result?: SandboxExecutionResult;
	waiting: ReadonlyArray<readonly [runId: string, byteSize: number]>;
}) =>
	Effect.gen(function* () {
		const calls: ScriptCall[] = [];
		const discarded: string[] = [];
		const dependencies = Layer.mergeAll(
			scriptCallsLayer((call) =>
				Effect.sync(() => {
					calls.push(call);
					return (
						options.result ?? scriptCallResult({ output: { superseded: ["second", "unknown"] } })
					);
				}),
			),
			Layer.mock(IngestionExecution)({
				discardWaiting: ({ runIds }) =>
					Effect.sync(() => {
						discarded.push(...runIds);
						return runIds.length;
					}),
			}),
			Layer.mock(ImportSourceStateStore)({
				loadWaiting: ({ runIds }) =>
					Effect.succeed(
						new Map(
							runIds
								.filter((runId) => runId !== "unreadable")
								.map((runId) => [
									runId,
									{
										runId,
										envelope: { rawBody: runId, contentType: "text/plain" },
										state: {
											...ingestionTestState,
											executionSettings: {
												userSettings: {},
												integration: { name: null, providerSpecifics: {}, ...limits },
											},
										},
									},
								]),
						),
					),
			}),
			makeImportsRepositoryTestLayer({
				listWaitingDeliveries: () =>
					Effect.succeed(
						options.waiting.map(([runId, byteSize]) => ({
							byteSize,
							runId: ImportRunId.make(runId),
						})),
					),
			}),
		);
		const deliveries = yield* Layer.build(
			SupersededDeliveries.layer.pipe(Layer.provide(dependencies)),
		).pipe(Effect.map(Context.get(SupersededDeliveries)));
		const dropped = yield* deliveries.drop(
			{ userId, runId: ImportRunId.make("current") },
			integrationId,
		);
		return { calls, dropped, discarded };
	});

const seed = Layer.effectDiscard(
	Effect.gen(function* () {
		const { installation } = yield* install("v1");
		yield* (yield* DatabaseSession).run((db) =>
			db
				.insert(tables.integration)
				.values({
					userId,
					lot: "sink",
					id: integrationId,
					provider: "fixture",
					providerSpecifics: {},
					clientProviderSpecifics: {},
					webhookToken: "fixture-token",
					pluginInstallationId: installation.id,
					extraSettings: { disableOnContinuousErrors: false },
				}),
		);
	}),
);

layer(seed.pipe(Layer.provideMerge(revisionDatabaseLayer)))((test) => {
	test.effect(
		"asks the active plugin's operation, and drops only the waiting deliveries it names",
		() =>
			Effect.gen(function* () {
				expect(
					yield* dropCase({
						waiting: [
							["first", 10],
							["second", 10],
						],
					}),
				).toEqual({ calls: [], dropped: 0, discarded: [] });
				const updated = yield* install("v2", "fixture.task");
				const { calls, dropped, discarded } = yield* dropCase({
					waiting: [
						["first", 10],
						["second", 10],
						["third", 10],
						["unreadable", 10],
						["fourth", 10],
					],
				});
				expect(calls.map(({ input }) => input)).toEqual([
					{ deliveries: ["first", "second", "third"].map(shown) },
				]);
				expect(calls[0]?.principal).toMatchObject({
					scriptSlug: "fixture.task",
					pluginRevision: { revisionId: updated.revisionId },
				});
				expect(discarded).toEqual(["second"]);
				expect(dropped).toBe(1);
			}),
	);

	test.effect(
		"shows the operation no more than fits one call, and nothing past a large delivery",
		() =>
			Effect.gen(function* () {
				yield* install("v2", "fixture.task");
				const { calls } = yield* dropCase({
					waiting: Array.from({ length: 20 }, (_, index) => [`run-${index}`, 64 * KIB] as const),
				});
				expect(calls[0]?.input).toEqual({
					deliveries: Array.from({ length: 16 }, (_, index) => shown(`run-${index}`)),
				});
				const gap = yield* dropCase({
					waiting: [
						["first", 10],
						["second", 10],
						["large", 65 * KIB],
						["third", 10],
					],
				});
				expect(gap.calls[0]?.input).toEqual({ deliveries: ["first", "second"].map(shown) });
			}),
	);

	test.effect("keeps every delivery when there is nothing to ask or no answer", () =>
		Effect.gen(function* () {
			yield* install("v2", "fixture.task");
			const waiting = [
				["first", 10],
				["second", 10],
			] as const;
			const single = yield* dropCase({ waiting: [["second", 10]] });
			expect(single).toEqual({ calls: [], dropped: 0, discarded: [] });
			const failed = yield* dropCase({
				waiting,
				result: sandboxExecutionFailure(
					new SandboxRunError({ kind: "script-failure", message: "unavailable" }),
				),
			});
			expect(failed.calls).toHaveLength(1);
			expect(failed.discarded).toEqual([]);
		}),
	);
});
