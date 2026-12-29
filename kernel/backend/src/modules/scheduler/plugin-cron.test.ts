import { expect } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { PluginCron } from "@ryot-io/contract/modules/plugins/manifest/scripts";
import { PluginPackageId, SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import {
	emptySandboxExecutionMetadata,
	fixtureManifest,
	testPluginPackageId,
} from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { it, withLayer } from "@ryot-io/testing/effect-test";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Context, Deferred, Effect, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { mutationAdmissionTestLayer } from "#modules/mutations/admission.test-support";
import type { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { makePluginRuntimeResolverTestLayer } from "#modules/plugins/catalog/runtime-resolver.test-support";
import type { PluginRevision, StoredPluginIdentity } from "#modules/plugins/packages/types";
import { makeAppConfigLayer, makeWorkflowEngine } from "#testing/effect";

import {
	pluginCronExecutionId,
	PluginCronSchedulerLive,
	PluginCronService,
	privatePluginCronExecutionId,
} from "./plugin-cron";
import { PluginCronSlots } from "./plugin-cron-slots";

type Catalog = Readonly<Record<string, PluginRegistryEntry>>;

type PluginRegistryEntry = PluginRevision & StoredPluginIdentity;

type CapturedRun = Parameters<WorkflowEngine["Service"]["execute"]>[1];

type ResolveActivePluginCron = PluginRuntimeResolver["Service"]["resolveActivePluginCron"];

class DispatchedRuns extends Context.Service<
	DispatchedRuns,
	Effect.Effect<ReadonlyArray<CapturedRun>>
>()("@ryot-io/kernel-backend/modules/scheduler/plugin-cron.test/DispatchedRuns") {}

class PluginCatalog extends Context.Service<
	PluginCatalog,
	{ readonly load: (plugin: PluginRegistryEntry) => Effect.Effect<void> }
>()("@ryot-io/kernel-backend/modules/scheduler/plugin-cron.test/PluginCatalog") {}

const recordingWorkflowEngineLayer = (failingExecutionId?: string) =>
	Layer.effectContext(
		Effect.gen(function* () {
			const dispatched = yield* Ref.make<ReadonlyArray<CapturedRun>>([]);
			return Context.make(
				WorkflowEngine,
				makeWorkflowEngine({
					execute: (_workflow, options) =>
						options.executionId === failingExecutionId
							? Effect.fail("dispatch failed")
							: Ref.update(dispatched, (all) => [...all, options]).pipe(
									Effect.as(options.executionId),
								),
				}),
			).pipe(Context.add(DispatchedRuns, Ref.get(dispatched)));
		}),
	);

const testDate = new Date(0);

// Grants each slot once, as an idle cron's slots are.
const slotsTestLayer = (considered: ReadonlySet<string> = new Set()) =>
	Layer.effect(
		PluginCronSlots,
		Effect.gen(function* () {
			const seen = yield* Ref.make(considered);
			return PluginCronSlots.of({
				admitted: () => Effect.void,
				claim: ({ executionId }) =>
					Ref.modify(seen, (ids) => [!ids.has(executionId), new Set([...ids, executionId])]),
			});
		}),
	);

const normalizedPlugin = (
	pluginSlug: string,
	schedule: PluginCron["schedule"] = { cron: "* * * * *" },
): PluginRegistryEntry => {
	const manifest = fixtureManifest(testPluginPackageId());
	const declared = manifest.scripts[0];
	assert(declared);
	const scriptSlug = `${pluginSlug}-script`;
	const script = { ...declared, slug: scriptSlug };
	const normalizedManifest = {
		...manifest,
		hooks: [],
		savedViews: [],
		scripts: [script],
		entitySchemas: [],
		signalSchemas: [],
		relationshipSchemas: [],
		metadata: { ...manifest.metadata },
		crons: [
			{ schedule, scriptSlug, slug: `${pluginSlug}-cron`, description: `${pluginSlug} cron` },
		],
	} satisfies PluginManifest;
	const { entry, ...metadata } = script;
	return {
		ownerId: null,
		id: `${pluginSlug}-id`,
		scope: "system" as const,
		manifest: normalizedManifest,
		contentHash: `${pluginSlug}-source`,
		packageId: manifest.metadata.packageId,
		activationId: `${pluginSlug}-activation`,
		scripts: [
			{
				entry,
				metadata,
				slug: scriptSlug,
				name: declared.name,
				contentHash: `${pluginSlug}-compiled`,
			},
		],
	};
};

const resolveFromCatalog =
	(plugins: Effect.Effect<Catalog>): ResolveActivePluginCron =>
	({ cronSlug, pluginId }) =>
		Effect.map(plugins, (current) => {
			const plugin = current[pluginId];
			const cron = plugin?.manifest.crons.find(({ slug }) => slug === cronSlug);
			if (!cron) {
				return null;
			}
			const slug = cron.scriptSlug;
			const kind =
				plugin?.manifest.scripts.find((script) => script.slug === slug)?.kind ?? "automation";
			return {
				cron,
				script: {
					slug,
					pluginId,
					name: slug,
					source: "source",
					providerId: null,
					compiledFormat: 1,
					createdAt: new Date(0),
					compiledCode: "compiled",
					contentHash: `${slug}-hash`,
					id: SandboxScriptId.make(`${slug}-id`),
					pluginRevisionId: `${pluginId}-revision-id`,
					metadata: {
						kind,
						slug,
						name: slug,
						capabilities: [],
						runtimeImports: [],
						requiredPluginConfigKeys: [],
					},
				},
			};
		});

const makeLayer = (
	options: {
		failingExecutionId?: string;
		considered?: ReadonlySet<string>;
		infrequentCronJobsSchedule?: string;
		plugins?: ReadonlyArray<PluginRegistryEntry>;
		resolveActivePluginCron?: (plugins: Effect.Effect<Catalog>) => ResolveActivePluginCron;
		listPrivateCronSchedules?: PluginRuntimeResolver["Service"]["listPrivateCronSchedules"];
	} = {},
) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const catalog = yield* Ref.make<Catalog>(
				Object.fromEntries((options.plugins ?? []).map((plugin) => [plugin.id, plugin])),
			);
			const plugins = Ref.get(catalog);
			return PluginCronService.layer.pipe(
				Layer.provideMerge(
					Layer.mergeAll(
						makeAppConfigLayer({
							scheduler: {
								infrequentCronJobsSchedule: options.infrequentCronJobsSchedule ?? "0 0 * * *",
							},
						}),
						mutationAdmissionTestLayer,
						slotsTestLayer(options.considered),
						makePluginRuntimeResolverTestLayer({
							listPrivateCronSchedules:
								options.listPrivateCronSchedules ?? (() => Effect.succeed([])),
							resolveActivePluginCron: (options.resolveActivePluginCron ?? resolveFromCatalog)(
								plugins,
							),
							listSystemCronSchedules: () =>
								Effect.map(plugins, (current) =>
									Object.values(current)
										.flatMap((plugin) =>
											plugin.manifest.crons.map((cron) => ({
												cron,
												pluginId: plugin.id,
												packageId: plugin.packageId,
											})),
										)
										.sort(
											(left, right) =>
												compareCodeUnits(left.packageId, right.packageId) ||
												compareCodeUnits(left.cron.slug, right.cron.slug),
										),
								),
						}),
						recordingWorkflowEngineLayer(options.failingExecutionId),
						Layer.succeed(PluginCatalog, {
							load: (plugin) =>
								Ref.update(catalog, (current) => ({ ...current, [plugin.id]: plugin })),
						}),
					),
				),
			);
		}),
	);

class SelectionGate extends Context.Service<
	SelectionGate,
	{ readonly release: Deferred.Deferred<void>; readonly selected: Deferred.Deferred<void> }
>()("@ryot-io/kernel-backend/modules/scheduler/plugin-cron.test/SelectionGate") {}

const gatedSelectionLayer = (plugins: ReadonlyArray<PluginRegistryEntry>) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const selected = yield* Deferred.make<void>();
			const release = yield* Deferred.make<void>();
			return Layer.merge(
				makeLayer({
					plugins,
					resolveActivePluginCron: (catalog) => (identity) =>
						Effect.gen(function* () {
							const plugin = (yield* catalog)[identity.pluginId];
							const cron = plugin?.manifest.crons.find(({ slug }) => slug === identity.cronSlug);
							assert(plugin);
							assert(cron);
							const script = plugin.scripts.find(({ slug }) => slug === cron.scriptSlug);
							assert(script);
							yield* Deferred.succeed(selected, undefined);
							yield* Deferred.await(release);
							return {
								cron,
								script: {
									...script,
									providerId: null,
									createdAt: testDate,
									pluginId: identity.pluginId,
									id: SandboxScriptId.make(`${script.contentHash}-id`),
									pluginRevisionId: `${identity.pluginId}-revision-id`,
								},
							};
						}),
				}),
				Layer.succeed(SelectionGate, { release, selected }),
			);
		}),
	);

withLayer(() => makeLayer({ plugins: [normalizedPlugin("fixture")] })).effect(
	"dispatches due plugin crons as deterministic system sandbox runs",
	() =>
		Effect.gen(function* () {
			const service = yield* PluginCronService;
			yield* service.dispatchDue(60_000);
			expect(yield* yield* DispatchedRuns).toEqual([
				{
					discard: true,
					executionId: "plugin-cron-10-fixture-id-12-fixture-cron-60000",
					payload: {
						input: {},
						lane: "background",
						resolutionMode: "exact",
						subject: { type: "system" },
						scriptId: SandboxScriptId.make("fixture-script-id"),
						executionId: "plugin-cron-10-fixture-id-12-fixture-cron-60000",
					},
				},
			]);
		}),
);

withLayer(() =>
	makeLayer({
		plugins: [
			{ ...normalizedPlugin("whiskey"), id: "first-id" },
			{ ...normalizedPlugin("whiskey"), id: "second-id" },
		],
	}),
).effect("gives same-name system schedules independent local-owner execution ids", () =>
	Effect.gen(function* () {
		yield* (yield* PluginCronService).dispatchDue(60_000);
		expect((yield* yield* DispatchedRuns).map(({ executionId }) => executionId).sort()).toEqual(
			[
				pluginCronExecutionId("first-id", "whiskey-cron", 60_000),
				pluginCronExecutionId("second-id", "whiskey-cron", 60_000),
			].sort(),
		);
	}),
);

withLayer(() =>
	makeLayer({
		infrequentCronJobsSchedule: "* * * * *",
		plugins: [normalizedPlugin("fixture", { tier: "infrequent" })],
	}),
).effect("resolves infrequent plugin cron schedules from application config", () =>
	Effect.gen(function* () {
		const service = yield* PluginCronService;
		yield* service.dispatchDue(60_000);
		expect(yield* yield* DispatchedRuns).toHaveLength(1);
	}),
);

const midnight = Date.UTC(2026, 0, 2);

withLayer(() =>
	makeLayer({ plugins: [normalizedPlugin("fixture", { tier: "infrequent" })] }),
).effect("runs the latest slot missed before boot under the execution id its tick uses", () =>
	Effect.gen(function* () {
		const service = yield* PluginCronService;
		yield* service.dispatchMissed(midnight + 6 * 60 * 60_000);
		yield* service.dispatchDue(midnight);
		expect((yield* yield* DispatchedRuns).map(({ executionId }) => executionId)).toEqual([
			pluginCronExecutionId("fixture-id", "fixture-cron", midnight),
		]);
	}),
);

const slotOf = (name: string) => pluginCronExecutionId(`${name}-id`, `${name}-cron`, midnight);

withLayer(() =>
	makeLayer({
		considered: new Set([slotOf("considered")]),
		plugins: [normalizedPlugin("considered"), normalizedPlugin("missing")],
	}),
).effect("skips considered cron slots at startup while dispatching missing work", () =>
	Effect.gen(function* () {
		yield* (yield* PluginCronService).dispatchMissed(midnight + 1);
		expect((yield* yield* DispatchedRuns).map(({ executionId }) => executionId)).toEqual([
			slotOf("missing"),
		]);
	}),
);

it.effect("dispatches the minutes that pass while missed slots are dispatched", () =>
	Effect.scoped(
		Effect.gen(function* () {
			const release = yield* Deferred.make<void>();
			const dispatched: number[] = [];
			yield* TestClock.setTime(90_000);
			yield* Layer.build(
				PluginCronSchedulerLive.pipe(
					Layer.provide(
						Layer.merge(
							makeAppConfigLayer({}),
							Layer.mock(PluginCronService)({
								dispatchDue: (scheduledAt) => Effect.sync(() => void dispatched.push(scheduledAt)),
								dispatchMissed: (now) =>
									Effect.andThen(
										Effect.sync(() => dispatched.push(now)),
										Deferred.await(release),
									),
							}),
						),
					),
				),
			);
			yield* TestClock.adjust("100 seconds");
			expect(dispatched).toEqual([90_000]);
			yield* Deferred.succeed(release, undefined);
			yield* TestClock.adjust("60 seconds");
			expect(dispatched).toEqual([90_000, 120_000, 180_000, 240_000]);
		}),
	),
);

withLayer(() =>
	makeLayer({
		infrequentCronJobsSchedule: "not a cron",
		plugins: [normalizedPlugin("fixture", { tier: "infrequent" })],
	}),
).effect("skips infrequent plugin crons when the configured schedule is invalid", () =>
	Effect.gen(function* () {
		const service = yield* PluginCronService;
		yield* service.dispatchDue(60_000);
		expect(yield* yield* DispatchedRuns).toEqual([]);
	}),
);

withLayer(makeLayer).effect("observes hot-loaded snapshots without scheduler registration", () =>
	Effect.gen(function* () {
		const service = yield* PluginCronService;
		yield* service.dispatchDue(60_000);
		yield* (yield* PluginCatalog).load(normalizedPlugin("hot"));
		yield* service.dispatchDue(120_000);
		expect((yield* yield* DispatchedRuns).map(({ executionId }) => executionId)).toEqual([
			"plugin-cron-6-hot-id-8-hot-cron-120000",
		]);
	}),
);

withLayer(() => gatedSelectionLayer([normalizedPlugin("fixture")])).effect(
	"dispatches a manifest entry and script selected from one snapshot during replacement",
	() =>
		Effect.gen(function* () {
			const replacement = normalizedPlugin("fixture");
			const replacementScript = replacement.scripts[0];
			assert(replacementScript);
			const { release, selected } = yield* SelectionGate;
			const service = yield* PluginCronService;
			const fiber = yield* Effect.forkChild(service.dispatchDue(60_000));
			yield* Deferred.await(selected);
			yield* (yield* PluginCatalog).load({
				...replacement,
				scripts: [{ ...replacementScript, contentHash: "new-compiled" }],
			});
			yield* Deferred.succeed(release, undefined);
			yield* Fiber.join(fiber);
			expect((yield* yield* DispatchedRuns)[0]?.payload).toMatchObject({
				scriptId: SandboxScriptId.make("fixture-compiled-id"),
			});
		}),
);

withLayer(() =>
	makeLayer({
		plugins: [normalizedPlugin("missing"), normalizedPlugin("working")],
		failingExecutionId: "plugin-cron-10-missing-id-12-missing-cron-60000",
	}),
).effect("isolates unavailable and failed cron dispatches", () =>
	Effect.gen(function* () {
		const service = yield* PluginCronService;
		yield* service.dispatchDue(60_000);
		expect((yield* yield* DispatchedRuns).map(({ executionId }) => executionId)).toEqual([
			"plugin-cron-10-working-id-12-working-cron-60000",
		]);
	}),
);

const privateCronSchedule = (installationId: string, userId: string) => ({
	installationId,
	userId: UserId.make(userId),
	pluginId: "private-plugin-id",
	packageId: PluginPackageId.make("test/private"),
	cron: {
		slug: "private-cron",
		description: "Private cron",
		scriptSlug: "private-script",
		schedule: { cron: "* * * * *" },
	} satisfies PluginCron,
});

const privateCronScriptRow = (installationId: string) => ({
	providerId: null,
	source: "source",
	compiledFormat: 1,
	createdAt: testDate,
	name: "Private script",
	slug: "private-script",
	compiledCode: "compiled",
	pluginId: "private-plugin-id",
	contentHash: "private-script-hash",
	pluginRevisionId: "private-revision-id",
	id: SandboxScriptId.make(`${installationId}-script-id`),
	metadata: {
		...emptySandboxExecutionMetadata,
		name: "Private script",
		slug: "private-script",
		kind: "automation" as const,
	},
});

const makePrivateCronLayer = (
	schedules: ReadonlyArray<ReturnType<typeof privateCronSchedule>>,
	dispatchable: ReadonlyArray<string> = schedules.map(({ installationId }) => installationId),
) =>
	PluginCronService.layer.pipe(
		Layer.provideMerge(
			Layer.mergeAll(
				slotsTestLayer(),
				mutationAdmissionTestLayer,
				makeAppConfigLayer({ scheduler: { infrequentCronJobsSchedule: "0 0 * * *" } }),
				makePluginRuntimeResolverTestLayer({
					listSystemCronSchedules: () => Effect.succeed([]),
					listPrivateCronSchedules: () => Effect.succeed([...schedules]),
					resolvePrivatePluginCron: ({ cronSlug, installationId }) => {
						const schedule = schedules.find(
							(candidate) =>
								candidate.cron.slug === cronSlug && candidate.installationId === installationId,
						);
						return Effect.succeed(
							schedule && dispatchable.includes(installationId)
								? {
										cron: schedule.cron,
										userId: schedule.userId,
										packageId: schedule.packageId,
										script: privateCronScriptRow(installationId),
									}
								: null,
						);
					},
				}),
				recordingWorkflowEngineLayer(),
			),
		),
	);

withLayer(() =>
	makePrivateCronLayer([
		privateCronSchedule("installation-1", "user-1"),
		privateCronSchedule("installation-2", "user-2"),
	]),
).effect("dispatches one private cron per installation with its owner subject", () =>
	Effect.gen(function* () {
		const service = yield* PluginCronService;
		yield* service.dispatchDue(60_000);
		expect(yield* yield* DispatchedRuns).toEqual([
			{
				discard: true,
				executionId: "private-plugin-cron-14-installation-1-12-private-cron-60000",
				payload: {
					input: {},
					lane: "background",
					resolutionMode: "exact",
					subject: { type: "user", userId: "user-1" },
					scriptId: SandboxScriptId.make("installation-1-script-id"),
					executionId: "private-plugin-cron-14-installation-1-12-private-cron-60000",
				},
			},
			{
				discard: true,
				executionId: "private-plugin-cron-14-installation-2-12-private-cron-60000",
				payload: {
					input: {},
					lane: "background",
					resolutionMode: "exact",
					subject: { type: "user", userId: "user-2" },
					scriptId: SandboxScriptId.make("installation-2-script-id"),
					executionId: "private-plugin-cron-14-installation-2-12-private-cron-60000",
				},
			},
		]);
	}),
);

withLayer(() => makePrivateCronLayer([privateCronSchedule("installation-1", "user-1")], [])).effect(
	"does not dispatch a private cron whose installation stopped being available",
	() =>
		Effect.gen(function* () {
			const service = yield* PluginCronService;
			yield* service.dispatchDue(60_000);
			expect(yield* yield* DispatchedRuns).toEqual([]);
		}),
);

it("separates private and system cron execution id spaces", () => {
	expect(privatePluginCronExecutionId("install-1", "trending", 60_000)).toBe(
		"private-plugin-cron-9-install-1-8-trending-60000",
	);
	expect(privatePluginCronExecutionId("a", "b-c", 60_000)).not.toBe(
		privatePluginCronExecutionId("a-b", "c", 60_000),
	);
	expect(privatePluginCronExecutionId("example", "trending", 60_000)).not.toBe(
		pluginCronExecutionId("example", "trending", 60_000),
	);
});
