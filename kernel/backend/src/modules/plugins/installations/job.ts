import type { InternalError } from "@ryot-io/contract/errors";
import type { PluginUserBootstrapEntity } from "@ryot-io/contract/modules/plugins/manifest/scripts";
import { PluginId, type SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect, Layer, Result, Schedule, Schema } from "effect";

import { asUnexpected, unexpected } from "#lib/domain/logged-rejection";
import { FoldMarks } from "#modules/derived-values/marks";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import type { ScriptPluginRevision } from "#modules/scripts/authorization/principal";
import { runUserBootstrapScript } from "#modules/scripts/executions/bootstrap";
import { registerSandboxJobHandler } from "#modules/scripts/executions/calls";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { SandboxWorkflowReferenceRepository } from "#modules/scripts/registry/workflow-references";
import { isSerializationFailure } from "#platform/db/errors";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue, makeJobKind } from "#platform/jobs/queue";
import type { JobContext } from "#platform/jobs/worker";

import { PluginCatalogInvalidator } from "../catalog/events";
import { PluginRuntimeResolver } from "../catalog/runtime-resolver";
import { PluginBootstrapEntities } from "./bootstrap-entities";
import { PluginInstallationRepository } from "./repository";

const PluginInstallationPayload = Schema.Struct({
	activationId: Schema.String,
	installationId: Schema.String,
});
type PluginInstallationPayload = typeof PluginInstallationPayload.Type;

type BootstrapInput = PluginInstallationPayload & {
	readonly userId: UserId;
	readonly entrySlug: string;
	readonly accountUserId: UserId;
};
type BootstrapEntry =
	| { readonly slug: string; readonly entities: ReadonlyArray<PluginUserBootstrapEntity> }
	| {
			readonly slug: string;
			readonly scriptId: SandboxScriptId;
			readonly pluginRevision: ScriptPluginRevision;
	  };

const PluginInstallationJob = makeJobKind("plugin-installation", {
	maxAttempts: 3,
	payload: PluginInstallationPayload,
});

const transientFailureRetry = Schedule.exponential("100 millis").pipe(Schedule.upTo({ times: 3 }));

const asRetriedUnexpected = <A, E, R>(effect: Effect.Effect<A, E, R>, message: string) =>
	asUnexpected(
		effect.pipe(Effect.retry({ while: isSerializationFailure, schedule: transientFailureRetry })),
		message,
	);

export const pluginInstallationBootstrapExecutionId = (
	installationId: string,
	activationId: string,
	entrySlug: string,
) =>
	`plugin-installation-bootstrap-${installationId.length}-${installationId}-${activationId.length}-${activationId}-${entrySlug.length}-${entrySlug}`;

export class PluginInstallationJobOperations extends Context.Service<PluginInstallationJobOperations>()(
	"@ryot-io/kernel-backend/modules/plugins/installations/job/PluginInstallationJobOperations",
	{
		make: Effect.gen(function* () {
			const runtime = yield* PluginRuntimeResolver;
			const sandboxRepository = yield* SandboxRepository;
			const workflowReferences = yield* SandboxWorkflowReferenceRepository;
			const invalidator = yield* PluginCatalogInvalidator;
			const database = yield* DatabaseSession;
			const installations = yield* PluginInstallationRepository;
			const bootstrapEntities = yield* PluginBootstrapEntities;
			const admission = yield* makeAccountAdmission;
			const bootstrapContext =
				yield* Effect.context<Effect.Services<ReturnType<typeof runUserBootstrapScript>>>();
			const folds = yield* FoldMarks;

			const begin = (installationId: string, activationId: string) =>
				asRetriedUnexpected(
					Effect.gen(function* () {
						const located = yield* installations.findById(installationId);
						if (!located) {
							return null;
						}
						return yield* database.transaction(
							runtime.lockCatalog([located.userId]).pipe(
								Effect.andThen(
									Effect.gen(function* () {
										const resolved = yield* runtime.resolveInstallationBootstrap(installationId);
										if (
											resolved?.health !== "installing" ||
											resolved.activationId !== activationId
										) {
											return null;
										}
										const entries: BootstrapEntry[] = [];
										const accountUserId = yield* admission.currentAccount(resolved.userId);
										const installation = yield* installations.findById(installationId);
										if (installation?.isInitialized) {
											return { entries, accountUserId, userId: resolved.userId };
										}
										for (const entry of resolved.entries) {
											if (entry.entities) {
												entries.push({ slug: entry.slug, entities: entry.entities });
												continue;
											}
											if (!entry.scriptId) {
												return yield* Effect.die(
													`Plugin installation bootstrap script is unavailable: ${entry.slug}`,
												);
											}
											const initialization = { activationId, installationId };
											const pin = yield* sandboxRepository.getScriptPin(
												entry.scriptId,
												undefined,
												{ type: "user", userId: resolved.userId },
												initialization,
											);
											if (!pin?.pluginRevision) {
												return yield* Effect.die(
													`Plugin installation bootstrap owner is unavailable: ${entry.slug}`,
												);
											}
											yield* workflowReferences.registerInTransaction({
												initialization,
												userId: resolved.userId,
												scriptId: entry.scriptId,
												contentHash: pin.contentHash,
												pluginId: pin.pluginRevision.id,
												expectedRevision: pin.pluginRevision,
												executionId: pluginInstallationBootstrapExecutionId(
													installationId,
													activationId,
													entry.slug,
												),
											});
											entries.push({
												slug: entry.slug,
												scriptId: entry.scriptId,
												pluginRevision: pin.pluginRevision,
											});
										}
										return { entries, accountUserId, userId: resolved.userId };
									}),
								),
							),
						);
					}),
					"Plugin installation could not be inspected",
				);

			const fail = (installationId: string, activationId: string, healthReason: string) =>
				asRetriedUnexpected(
					Effect.gen(function* () {
						const installation = yield* installations.findById(installationId);
						if (installation) {
							yield* database.transaction(
								installations
									.updateHealthForActivation({
										healthReason,
										activationId,
										health: "failed",
										id: installationId,
										userId: UserId.make(installation.userId),
									})
									.pipe(
										Effect.tap((updated) =>
											updated ? invalidator.user(UserId.make(installation.userId)) : Effect.void,
										),
									),
							);
						}
					}),
					"Plugin installation failure could not be recorded",
				);

			const complete = (installationId: string, activationId: string, userId: UserId) =>
				asRetriedUnexpected(
					database
						.transaction(
							Effect.gen(function* () {
								const installation = yield* installations.findById(installationId);
								if (installation?.userId !== userId) {
									return false;
								}
								const updated = yield* installations.updateHealthForActivation({
									userId,
									activationId,
									health: "ready",
									id: installationId,
									healthReason: null,
								});
								if (updated) {
									yield* invalidator.user(userId);
									yield* folds.queueRevisionReplay({
										userId,
										pluginId: PluginId.make(installation.pluginId),
									});
								}
								return updated;
							}),
						)
						.pipe(Effect.asVoid),
					"Plugin installation completion could not be recorded",
				);

			const runBootstrapEntry = (
				input: BootstrapInput & {
					readonly scriptId: SandboxScriptId;
					readonly pluginRevision: ScriptPluginRevision;
				},
			) => {
				const executionId = pluginInstallationBootstrapExecutionId(
					input.installationId,
					input.activationId,
					input.entrySlug,
				);
				return asUnexpected(
					runUserBootstrapScript({
						executionId,
						userId: input.userId,
						scriptId: input.scriptId,
						pluginRevision: input.pluginRevision,
						initialization: {
							activationId: input.activationId,
							installationId: input.installationId,
						},
					}).pipe(
						Effect.flatMap((result) =>
							result.error ? Effect.die(result.error.message) : Effect.void,
						),
						Effect.ensuring(workflowReferences.release(executionId).pipe(Effect.orDie)),
						Effect.provideContext(bootstrapContext),
					),
					`Plugin installation bootstrap entry failed: ${input.entrySlug}`,
				);
			};

			const ensureBootstrapEntities = (
				input: BootstrapInput & { readonly entities: ReadonlyArray<PluginUserBootstrapEntity> },
			) =>
				asRetriedUnexpected(
					Effect.gen(function* () {
						const installation = yield* installations.findById(input.installationId);
						if (!installation) {
							return yield* Effect.die("Plugin installation is unavailable");
						}
						return yield* bootstrapEntities.ensure({
							userId: input.userId,
							entities: input.entities,
							entrySlug: input.entrySlug,
							accountUserId: input.accountUserId,
							installedAt: installation.createdAt,
							installationId: input.installationId,
							pluginId: PluginId.make(installation.pluginId),
							executionId: pluginInstallationBootstrapExecutionId(
								input.installationId,
								input.activationId,
								input.entrySlug,
							),
						});
					}),
					`Plugin installation bootstrap entry failed: ${input.entrySlug}`,
				);

			return {
				fail,
				begin,
				complete,
				runBootstrapEntry,
				ensureBootstrapEntities,
				releaseBootstrapEntry: (installationId: string, activationId: string, entrySlug: string) =>
					asRetriedUnexpected(
						workflowReferences.release(
							pluginInstallationBootstrapExecutionId(installationId, activationId, entrySlug),
						),
						"Plugin installation bootstrap pin could not be released",
					),
			};
		}),
	},
) {}

export const PluginInstallationJobOperationsLive = Layer.effect(
	PluginInstallationJobOperations,
	PluginInstallationJobOperations.make,
);

export const runPluginInstallationJob = Effect.fn("PluginInstallationJob")(
	function* (payload: PluginInstallationPayload, job: JobContext) {
		yield* Effect.annotateCurrentSpan({ jobId: job.id, installationId: payload.installationId });
		const operations = yield* PluginInstallationJobOperations;
		const markFailed = (healthReason: string) =>
			operations.fail(payload.installationId, payload.activationId, healthReason);

		const started = yield* operations
			.begin(payload.installationId, payload.activationId)
			.pipe(Effect.result);
		if (Result.isFailure(started)) {
			yield* markFailed("Plugin installation could not be started");
			return;
		}
		if (started.success === null) {
			return;
		}

		const { userId, entries, accountUserId } = started.success;
		for (const [index, entry] of entries.entries()) {
			const input = { ...payload, userId, accountUserId, entrySlug: entry.slug };
			const executed = yield* (
				"entities" in entry
					? operations.ensureBootstrapEntities({ ...input, entities: entry.entities })
					: operations.runBootstrapEntry({
							...input,
							scriptId: entry.scriptId,
							pluginRevision: entry.pluginRevision,
						})
			).pipe(Effect.result);
			if (Result.isFailure(executed)) {
				for (const skipped of entries.slice(index + 1).filter((next) => "scriptId" in next)) {
					yield* operations.releaseBootstrapEntry(
						payload.installationId,
						payload.activationId,
						skipped.slug,
					);
				}
				yield* markFailed(`Plugin installation bootstrap failed: ${entry.slug}`);
				return;
			}
		}

		const completed = yield* operations
			.complete(payload.installationId, payload.activationId, userId)
			.pipe(Effect.result);
		if (Result.isFailure(completed)) {
			yield* markFailed("Plugin installation could not be completed");
		}
	},
	(effect, payload) => Effect.annotateLogs(effect, { installationId: payload.installationId }),
);

export const PluginInstallationJobLive = registerSandboxJobHandler(
	PluginInstallationJob,
	runPluginInstallationJob,
);

export class PluginInstallationLifecycleDispatcher extends Context.Service<PluginInstallationLifecycleDispatcher>()(
	"@ryot-io/kernel-backend/modules/plugins/installations/job/PluginInstallationLifecycleDispatcher",
	{
		make: Effect.succeed({
			dispatch: (_input: PluginInstallationPayload): Effect.Effect<void, InternalError> =>
				Effect.void,
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const PluginInstallationLifecycleDispatcherLive = Layer.effect(
	PluginInstallationLifecycleDispatcher,
	Effect.gen(function* () {
		const jobs = yield* JobQueue;
		return {
			dispatch: (payload: PluginInstallationPayload) =>
				jobs
					.enqueue(PluginInstallationJob, payload, {
						key: `${payload.installationId}:${payload.activationId}`,
					})
					.pipe(Effect.asVoid, Effect.mapError(unexpected)),
		};
	}),
);
