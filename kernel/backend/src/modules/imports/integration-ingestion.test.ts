import { expect } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import type { IngestionCapture, IngestionRun } from "@ryot-io/contract/modules/imports/ingestion";
import { ImportConflictError } from "@ryot-io/contract/modules/imports/schemas";
import { type ImportRunId, IntegrationId, SandboxScriptId } from "@ryot-io/contract/schema/brands";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { it } from "@ryot-io/testing/effect-test";
import { anyOf, objectContaining } from "@ryot-io/testing/matchers";
import { Effect, Fiber, Layer } from "effect";

import { makeImportsRepositoryTestLayer } from "#modules/imports/repository.test-support";
import { mutationAdmissionTestLayer } from "#modules/mutations/admission.test-support";
import { IngestionReadinessService } from "#modules/plugins/catalog/readiness-service";
import { PluginUserSettingsReader } from "#modules/plugins/preferences/user-settings-reader";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { DeferredCompletions } from "#platform/jobs/completion";
import { uncountedUsageLayer } from "#testing/effect";

import { IngestionCaptures } from "./capture-service";
import { IngestionExecution } from "./execution-service";
import {
	ingestionTestRevision,
	ingestionTestRun,
	ingestionTestScope,
	ingestionTestState,
} from "./ingestion.test-support";
import { IntegrationIngestion, type IntegrationIngestionSource } from "./integration-ingestion";
import type { PreparedIngestionRelease } from "./runtime/prepared-release";
import { ImportSourceStateStore } from "./runtime/source-state-store";
import { ImportRunError } from "./runtime/workflow-errors";
import { ImportWorkflowPinning } from "./workflow-pinning";

const integration: IntegrationIngestionSource = {
	name: null,
	lot: "sink",
	minimumProgress: 2,
	provider: "fixture",
	maximumProgress: 95,
	providerSpecifics: {},
	userId: ingestionTestScope.userId,
	pluginInstallationId: "installation-1",
	id: IntegrationId.make("integration-1"),
};
const ingestionPlan = {
	operation: "workflow.example-integration",
	selection: { "integration-adapter": "integration.fixture" },
};
const storageUnavailable = new ImportRunError({ message: "Storage is unavailable" });
const envelopeFixture = {
	ordinal: 33,
	checkpoint: null,
	id: "admitted-envelope",
	state: "sealed" as const,
	phase: "collection" as const,
	payload: { byteSize: 2, checksum: "checksum", locator: "durable-envelope" },
};
const runCase = (
	options: {
		ready?: boolean;
		expired?: boolean;
		released?: boolean;
		hasRunAhead?: boolean;
		recoverable?: boolean;
		storageHangs?: boolean;
		storageTakesFrom?: number;
		interruptPreparation?: boolean;
		status?: IngestionRun["status"];
		lot?: "sink" | "yank" | "browser";
		selection?: Readonly<Record<string, string>>;
	} = {},
) =>
	Effect.gen(function* () {
		let run = ingestionTestRun({
			integrationId: integration.id,
			status: options.status ?? "blocked",
			plan: options.status === "pending" ? ingestionTestRun().plan : null,
			pins: options.status === "pending" ? ingestionTestRun().pins : null,
		});
		let prepared: null | PreparedIngestionRelease = null;
		let interrupted = false;
		let reserved: null | IngestionCapture = null;
		let envelopeCapture: null | IngestionCapture = null;
		let writes = 0;
		const writeEnvelope = Effect.suspend(() => {
			if (reserved && ++writes < (options.storageTakesFrom ?? 1)) {
				return Effect.fail(storageUnavailable);
			}
			envelopeCapture = reserved;
			return Effect.succeed(reserved ?? envelopeFixture);
		});
		const submissions = new Map<string, { readonly digest: string; readonly runId: ImportRunId }>();
		const calls: { method: string; input: unknown }[] = [];
		const record = (method: string, input: unknown) =>
			Effect.sync(() => {
				calls.push({ input, method });
			});
		const dependencies = Layer.mergeAll(
			uncountedUsageLayer,
			BunCrypto.layerSecureRandom,
			Layer.succeed(DeferredCompletions, {
				complete: ({ executionId }) => record("complete", executionId),
			}),
			Layer.mock(ScriptExecutionService)({}),
			mutationAdmissionTestLayer,
			Layer.mock(IngestionCaptures)({
				recover: () => record("recover", null).pipe(Effect.andThen(writeEnvelope)),
				store: () =>
					record("store", null).pipe(
						Effect.andThen(options.storageHangs ? Effect.never : writeEnvelope),
					),
				reserve: (capture) =>
					record("reserve", capture.id).pipe(
						Effect.andThen(
							Effect.sync(() => {
								reserved = {
									id: capture.id,
									phase: capture.phase,
									state: capture.state,
									ordinal: capture.ordinal,
									payload: capture.payload,
									checkpoint: capture.checkpoint,
								};
							}),
						),
					),
			}),
			Layer.mock(IngestionExecution)({
				cleanup: (scope) => record("cleanup", scope),
				prepareSettlement: ({ status }) => Effect.succeed(status),
				finishSettlement: ({ failureReason }) =>
					record("settle", failureReason).pipe(Effect.as(true)),
			}),
			makeImportsRepositoryTestLayer({
				listBatches: () => Effect.succeed([]),
				getCapture: () => Effect.succeed(null),
				getIngestionRun: () => Effect.sync(() => run),
				getIngestionRunControl: () => Effect.sync(() => run),
				getPreparedRelease: () => Effect.sync(() => prepared),
				awaitIntegrationTurn: () => Effect.succeed(options.hasRunAhead ?? false),
				expireDelivery: (input) =>
					record("expire", input).pipe(Effect.as(options.expired ?? false)),
				getIntegrationInput: () =>
					Effect.sync(() => ({ envelope: envelopeCapture, lot: options.lot ?? "yank" })),
				releaseSubmission: ({ runId }) =>
					Effect.sync(() => {
						for (const [key, submission] of submissions) {
							if (submission.runId === runId) {
								submissions.delete(key);
							}
						}
					}),
				blockDelivery: (_scope, blockReasons) =>
					record("block", blockReasons).pipe(
						Effect.andThen(
							Effect.sync(() => {
								run = { ...run, blockReasons, status: "blocked" };
							}),
						),
					),
				claimSubmission: (input) =>
					Effect.sync(() => {
						const claimed = submissions.get(input.key) ?? null;
						if (claimed === null) {
							submissions.set(input.key, { runId: input.runId, digest: input.digest });
						}
						return claimed;
					}),
				releaseDelivery: (input) =>
					record("release", input).pipe(
						Effect.andThen(
							Effect.sync(() => {
								if (options.released === false) {
									run = { ...run, status: "expired" };
									return false;
								}
								run = { ...run, pins: input.pins, plan: input.plan, status: "pending" };
								return true;
							}),
						),
					),
				createDeliveryRun: (input) =>
					record("admit", input).pipe(
						Effect.andThen(
							Effect.sync(() => {
								if (submissions.size === 0) {
									run = {
										...run,
										id: input.runId,
										blockReasons: input.blockReasons,
										status: input.blockReasons.length > 0 ? "blocked" : "pending",
									};
								}
							}),
						),
					),
				getPayloadReservation: () =>
					Effect.sync(() =>
						reserved?.payload
							? {
									released: false,
									retiring: false,
									id: reserved.id,
									writeStarted: false,
									stagingExecutionId: null,
									inputFingerprint: "input",
									ordinal: reserved.ordinal,
									payload: reserved.payload,
									capturePhase: reserved.phase,
									captureState: "sealed" as const,
									runId: ingestionTestScope.runId,
									checkpoint: reserved.checkpoint,
									recoveryBytes: options.recoverable === false ? null : "copy",
								}
							: null,
					),
			}),
			Layer.mock(ImportSourceStateStore)({
				load: () => Effect.succeed(ingestionTestState),
				sealEnvelope: (scope, envelope) =>
					record("seal", envelope).pipe(
						Effect.as({
							...envelopeFixture,
							scope,
							maxBytes: 1024,
							recoverable: options.recoverable ?? true,
							bytes: new TextEncoder().encode(envelope.rawBody),
						}),
					),
				store: (input) =>
					record("state", input).pipe(
						Effect.andThen(() => {
							if (options.interruptPreparation && !interrupted) {
								interrupted = true;
								return Effect.fail(new ImportRunError({ message: "Publication interrupted" }));
							}
							return Effect.void;
						}),
					),
			}),
			Layer.mock(PluginUserSettingsReader)({
				forRevision: () =>
					Effect.succeed({
						installationId: "installation-1",
						userSettings: { timezone: "Pacific/Auckland" },
						userSettingsSchema: {
							unknownKeys: "strict",
							fields: {
								timezone: {
									type: "string",
									description: "Import timezone",
									label: { key: "test.timezone" },
								},
							},
						},
					}),
			}),
			Layer.mock(ImportWorkflowPinning)({
				preRegister: (input) =>
					record("pin", input).pipe(
						Effect.tap(() =>
							Effect.sync(() => {
								if (input.preparedRelease) {
									prepared = {
										...input.preparedRelease,
										state: {
											...input.preparedRelease.state,
											pluginRevision: ingestionTestRevision,
										},
									};
									run = { ...run, pins: input.expectedPins };
								}
							}),
						),
						Effect.as({
							pluginRevision: ingestionTestRevision,
							registrationStatus: "registered" as const,
						}),
					),
			}),
			Layer.mock(IngestionReadinessService)({
				evaluateIntegration: (input) =>
					record("evaluate", input).pipe(
						Effect.as({
							pins: {
								pluginRevisionId: "revision-1",
								pluginConfigRevisionId: "config-1",
								scriptId: SandboxScriptId.make("script-1"),
							},
							readiness: {
								ready: options.ready ?? true,
								blockReasons:
									options.ready === false
										? [{ key: "token", code: "configuration-required" as const }]
										: [],
								plan: {
									operation: "workflow.example-integration",
									selection: options.selection ?? { "integration-adapter": "integration.fixture" },
								},
							},
							script: {
								name: "Fixture",
								providerId: null,
								contentHash: "hash",
								pluginId: "plugin-1",
								pluginRevisionId: "revision-1",
								slug: "workflow.example-integration",
								id: SandboxScriptId.make("script-1"),
								metadata: {
									name: "Fixture",
									capabilities: [],
									runtimeImports: [],
									kind: "workflow" as const,
									slug: "workflow.example-integration",
								},
							},
							source: {
								slug: "fixture",
								entitlement: null,
								pluginId: "plugin-1",
								capability: "webhook" as const,
								pluginScope: "system" as const,
								settingsSchema: { fields: {} },
								installationId: "installation-1",
								scriptSlug: "workflow.example-integration",
								packageId: ingestionTestRevision.packageId,
								name: { key: "test.fixture", namespace: "example-plugin" },
								description: { key: "test.fixture", namespace: "example-plugin" },
								reference: {
									slug: "fixture",
									owner: { kind: "plugin" as const, pluginId: ingestionTestRevision.id },
								},
								readinessMetadata: {
									scripts: [],
									workflows: [],
									configLabels: {},
									oauthProviders: [],
									availableConfigKeys: [],
								},
								configContext: {
									ownerUserId: null,
									kind: "revision" as const,
									configSchema: { fields: {} },
									pluginRevisionId: "revision-1",
									pluginConfigRevisionId: "config-1",
								},
							},
						}),
					),
			}),
		);
		const context = yield* Layer.build(
			IntegrationIngestion.layer.pipe(Layer.provideMerge(dependencies)),
		);
		return { calls, context, getRun: () => run };
	});

it.effect.each([true, false])(
	"wakes a delivery at once only when no run is ahead of it (run ahead: %s)",
	(hasRunAhead) =>
		Effect.gen(function* () {
			const test = yield* runCase({ hasRunAhead });
			const service = yield* Effect.provideContext(IntegrationIngestion, test.context);
			yield* service.awaitTurn({
				scope: ingestionTestScope,
				integrationId: integration.id,
				target: {
					deferredName: "turn",
					workflowName: "integration-run",
					executionId: ingestionTestScope.runId,
				},
			});
			expect(test.calls).toEqual(
				hasRunAhead ? [] : [{ method: "complete", input: ingestionTestScope.runId }],
			);
		}),
);

it.effect.each(["blocked", "pending"] as const)(
	"rejects a %s sink with no durable envelope",
	(status) =>
		Effect.gen(function* () {
			const test = yield* runCase({ status, lot: "sink" });
			const service = yield* Effect.provideContext(IntegrationIngestion, test.context);
			expect(yield* service.inputReady(ingestionTestScope)).toBe(false);
			expect(yield* service.release(ingestionTestScope, integration)).toBe(false);
			assertExitFails(
				yield* Effect.exit(service.recoverInput(ingestionTestScope)),
				new ImportRunError({ message: "Integration admitted envelope is not sealed" }),
			);
			expect(test.calls.map((call) => call.method)).toEqual(["recover"]);
		}),
);

it.effect(
	"answers a repeated delivery with the run its submission key claimed and refuses another body under that key",
	() =>
		Effect.gen(function* () {
			const test = yield* runCase({ lot: "sink" });
			const service = yield* Effect.provideContext(IntegrationIngestion, test.context);
			const delivery = {
				rawBody: "{}",
				submissionKey: "delivery-1",
				contentType: "application/json",
			};
			const first = yield* service.admitDelivery(integration, delivery);
			expect(first.release).toBe(true);
			expect(yield* service.admitDelivery(integration, delivery)).toEqual(first);
			expect(test.calls.filter((call) => call.method === "reserve")).toHaveLength(1);
			expect(yield* service.release(first, integration)).toBe(true);
			expect(yield* service.admitDelivery(integration, delivery)).toEqual({
				...first,
				release: false,
			});
			assertExitFails(
				yield* Effect.exit(service.admitDelivery(integration, { ...delivery, rawBody: "[]" })),
				new ImportConflictError({
					reason: { runId: first.runId, code: "submission-key-conflict" },
				}),
			);
		}),
);

it.effect.each(["sink", "browser"] as const)(
	"releases a %s delivery from the copy kept with its run once storage takes it",
	(lot) =>
		Effect.gen(function* () {
			const test = yield* runCase({ lot, storageTakesFrom: 2 });
			const service = yield* Effect.provideContext(IntegrationIngestion, test.context);
			const { release, ...scope } = yield* service.admitDelivery(
				{ ...integration, lot },
				{ rawBody: "{}", contentType: "application/json" },
			);
			expect(release).toBe(true);
			assertExitFails(
				yield* Effect.exit(service.release(scope, { ...integration, lot })),
				storageUnavailable,
			);
			expect(test.getRun()).toMatchObject({ plan: null, status: "pending" });
			expect(yield* service.release(scope, { ...integration, lot })).toBe(true);
			expect(test.getRun()).toMatchObject({ status: "pending", plan: ingestionPlan });
		}),
);

it.effect(
	"fails a delivery too large to keep a copy of when storage does not take it, and accepts it again",
	() =>
		Effect.gen(function* () {
			const test = yield* runCase({ lot: "sink", recoverable: false, storageTakesFrom: 2 });
			const service = yield* Effect.provideContext(IntegrationIngestion, test.context);
			const send = service.admitDelivery(integration, {
				rawBody: "{}",
				submissionKey: "delivery-1",
				contentType: "application/json",
			});
			assertExitFails(yield* Effect.exit(send), storageUnavailable);
			expect(test.calls.at(-1)).toEqual({
				method: "settle",
				input: { code: "captured-input-unavailable" },
			});
			const failedRunId = test.getRun().id;
			const retried = yield* send;
			expect(retried.release).toBe(true);
			expect<string>(retried.runId).not.toBe(failedRunId);
		}),
);

it.effect("refuses to repeat a large delivery its first request has not stored", () =>
	Effect.gen(function* () {
		const test = yield* runCase({ lot: "sink", recoverable: false, storageHangs: true });
		const service = yield* Effect.provideContext(IntegrationIngestion, test.context);
		const send = service.admitDelivery(integration, {
			rawBody: "{}",
			submissionKey: "delivery-1",
			contentType: "application/json",
		});
		const first = yield* Effect.forkChild(send, { startImmediately: true });
		assertExitFails(
			yield* Effect.exit(send),
			new ImportRunError({ message: "The delivery's first request has not stored it" }),
		);
		yield* Fiber.interrupt(first);
	}),
);

it.effect("records what needs setting up and the unchanged transport with a delivery's run", () =>
	Effect.gen(function* () {
		const test = yield* runCase({ ready: false });
		const envelope = {
			rawBody: "--boundary\r\nraw transport",
			contentType: "multipart/form-data; boundary=boundary",
		};
		yield* Effect.flatMap(IntegrationIngestion, (service) =>
			service.admitDelivery(integration, envelope),
		).pipe(Effect.provideContext(test.context));
		expect(test.calls.map((call) => call.method)).toEqual(["evaluate", "seal", "admit", "reserve"]);
		expect(test.calls[1]?.input).toEqual(envelope);
		expect(test.calls[2]?.input).toEqual<unknown>(
			objectContaining({
				acceptedAt: anyOf(Date),
				blockReasons: [objectContaining({ key: "token", code: "configuration-required" })],
			}),
		);
	}),
);

it.effect(
	"resumes interrupted preparation from the retained plan without evaluating current configuration",
	() =>
		Effect.gen(function* () {
			const test = yield* runCase({ interruptPreparation: true });
			const release = Effect.flatMap(IntegrationIngestion, (service) =>
				service.release(ingestionTestScope, integration),
			).pipe(Effect.provideContext(test.context));
			expect((yield* Effect.exit(release))._tag).toBe("Failure");
			expect(yield* release).toBe(true);
			expect(test.calls.map((call) => call.method)).toEqual([
				"evaluate",
				"pin",
				"state",
				"state",
				"release",
			]);
			expect(test.getRun().plan).toEqual(ingestionPlan);
		}),
);

it.effect("blocks a delivery once, and pins nothing, while something needs setting up", () =>
	Effect.gen(function* () {
		const test = yield* runCase({ ready: false });
		const release = Effect.flatMap(IntegrationIngestion, (service) =>
			service.release(ingestionTestScope, integration),
		).pipe(Effect.provideContext(test.context));
		expect(yield* release).toBe(false);
		expect(yield* release).toBe(false);
		expect(test.calls.map((call) => call.method)).toEqual(["evaluate", "block", "evaluate"]);
		expect(test.getRun().blockReasons).toEqual([{ key: "token", code: "configuration-required" }]);
	}),
);

it.effect("releases a workflow whose plan selects nothing", () =>
	Effect.gen(function* () {
		const test = yield* runCase({ selection: {} });
		expect(
			yield* Effect.flatMap(IntegrationIngestion, (service) =>
				service.release(ingestionTestScope, integration),
			).pipe(Effect.provideContext(test.context)),
		).toBe(true);
		expect(test.getRun().plan).toEqual({
			selection: {},
			operation: "workflow.example-integration",
		});
	}),
);

it.effect(
	"retains exact configuration and durable executable input before guarded release and reuses released pins",
	() =>
		Effect.gen(function* () {
			const test = yield* runCase();
			const release = Effect.flatMap(IntegrationIngestion, (service) =>
				service.release(ingestionTestScope, integration),
			).pipe(Effect.provideContext(test.context));
			expect(yield* release).toBe(true);
			expect(yield* release).toBe(true);
			expect(test.calls.map((call) => call.method)).toEqual([
				"evaluate",
				"pin",
				"state",
				"release",
			]);
			expect(test.calls[1]?.input).toMatchObject({
				preparedRelease: {
					state: { workflowScriptId: "script-1", sourcePayload: { integrationId: integration.id } },
				},
				expectedPins: {
					scriptId: "script-1",
					executionId: "run-1-import",
					pluginRevisionId: "revision-1",
					pluginConfigRevisionId: "config-1",
				},
			});
			expect(test.getRun().plan).toEqual(ingestionPlan);
		}),
);

it.effect("captures integration settings selected when a blocked run is released", () =>
	Effect.gen(function* () {
		const selected = {
			...integration,
			name: "Study",
			minimumProgress: 15,
			maximumProgress: 85,
			providerSpecifics: { filters: ["item"], provider: "provider" },
		};
		const test = yield* runCase();
		const service = yield* Effect.provideContext(IntegrationIngestion, test.context);

		expect(yield* service.release(ingestionTestScope, selected)).toBe(true);
		expect(test.calls.find((call) => call.method === "evaluate")?.input).toMatchObject({
			settings: selected.providerSpecifics,
		});
		expect(test.calls.find((call) => call.method === "pin")?.input).toMatchObject({
			preparedRelease: {
				state: {
					executionSettings: {
						userSettings: { timezone: "Pacific/Auckland" },
						integration: {
							name: "Study",
							minimumProgress: 15,
							maximumProgress: 85,
							providerSpecifics: selected.providerSpecifics,
						},
					},
				},
			},
		});
	}),
);

it.effect(
	"cleans retained authority when expiry wins release and cleans only a winning expiry",
	() =>
		Effect.gen(function* () {
			const losing = yield* runCase({ released: false });
			expect(
				yield* Effect.flatMap(IntegrationIngestion, (service) =>
					service.release(ingestionTestScope, integration),
				).pipe(Effect.provideContext(losing.context)),
			).toBe(false);
			expect(losing.calls.map((call) => call.method)).toEqual([
				"evaluate",
				"pin",
				"state",
				"release",
				"cleanup",
			]);
			for (const expired of [false, true]) {
				const test = yield* runCase({ expired });
				yield* Effect.flatMap(IntegrationIngestion, (service) =>
					service.expire(ingestionTestScope),
				).pipe(Effect.provideContext(test.context));
				expect(test.calls.map((call) => call.method)).toEqual(
					expired ? ["expire", "cleanup"] : ["expire"],
				);
			}
		}),
);
