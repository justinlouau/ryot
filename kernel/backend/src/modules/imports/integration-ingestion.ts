import { INGESTION_CAPTURE_MAX_BYTES } from "@ryot-io/contract/modules/imports/ingestion";
import type {
	IngestionActivity,
	IngestionBatch,
	IngestionCapture,
	IngestionIssue,
	IngestionScope,
} from "@ryot-io/contract/modules/imports/ingestion";
import {
	ImportConflictError,
	type ImportRunFailureReason,
} from "@ryot-io/contract/modules/imports/schemas";
import type { IntegrationSnapshot } from "@ryot-io/contract/modules/integrations/schemas";
import type { IntegrationLot } from "@ryot-io/contract/modules/integrations/types";
import { resolveStoredPluginUserSettings } from "@ryot-io/contract/modules/plugins/user-settings";
import { ImportRunId, IntegrationId, UserId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	genericImportChunkSchema,
	integrationConfirmationWorkflowInputSchema,
	integrationConfirmationWorkflowResultSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import { sha256Base64Url } from "@ryot-io/ts-utils/crypto";
import { jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { Context, DateTime, Effect, Exit, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";

import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { IngestionReadinessService } from "#modules/plugins/catalog/readiness-service";
import { PluginUserSettingsReader } from "#modules/plugins/preferences/user-settings-reader";
import { samePluginPin } from "#modules/scripts/authorization/principal";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { DatabaseSession } from "#platform/db/session";
import { type DeferredCompletion, DeferredCompletions } from "#platform/jobs/completion";
import { UsageObserver } from "#platform/usage";

import { genericIngestionBatchResult, reconcileGenericIngestionBatch } from "./batch-results";
import { IngestionCaptures } from "./capture-service";
import { IngestionExecution, type IngestionSettlementStatus } from "./execution-service";
import { ImportsRepository } from "./repository";
import {
	type IngestionRecoveryCursor,
	nextRecoveryCursor,
	RECOVERY_PAGE_SIZE,
} from "./runtime/recovery-cursor";
import { ImportIntegrationExecutionSettings } from "./runtime/source-state";
import { ImportSourceStateStore } from "./runtime/source-state-store";
import { ImportRunError } from "./runtime/workflow-errors";
import { ImportWorkflowPinning } from "./workflow-pinning";

export type IntegrationIngestionSource = {
	readonly userId: UserId;
	readonly pluginInstallationId: null | string;
} & Pick<
	IntegrationSnapshot,
	"id" | "lot" | "name" | "provider" | "minimumProgress" | "maximumProgress" | "providerSpecifics"
>;

const hasSealedDelivery = ({
	lot,
	envelope,
}: {
	readonly lot: null | IntegrationLot;
	readonly envelope: null | IngestionCapture;
}) =>
	(lot === "sink" || lot === "browser") &&
	envelope?.state === "sealed" &&
	envelope.payload !== null;

/** Rolls back a delivery's run when its submission key already names another run. */
class SubmissionClaimed extends Schema.TaggedError<
	SubmissionClaimed,
	{ readonly brand: unique symbol }
>()("SubmissionClaimed", { runId: ImportRunId, digest: Schema.String }) {}

export class IntegrationConfirmationError extends Schema.TaggedError<
	IntegrationConfirmationError,
	{ readonly brand: unique symbol }
>()("IntegrationConfirmationError", { message: Schema.String }) {}

export class IntegrationIngestion extends Context.Service<IntegrationIngestion>()(
	"@ryot-io/kernel-backend/modules/imports/integration-ingestion/IntegrationIngestion",
	{
		make: Effect.gen(function* () {
			const repository = yield* ImportsRepository;
			const database = yield* DatabaseSession;
			const admission = yield* makeAccountAdmission;
			const readiness = yield* IngestionReadinessService;
			const pluginSettings = yield* PluginUserSettingsReader;
			const pinning = yield* ImportWorkflowPinning;
			const states = yield* ImportSourceStateStore;
			const execution = yield* IngestionExecution;
			const captures = yield* IngestionCaptures;
			const usage = yield* UsageObserver;
			const sandbox = yield* ScriptExecutionService;
			const completions = yield* DeferredCompletions;
			const random = yield* SecureRandom.SecureRandom;
			const inputReady = Effect.fn("IntegrationIngestion.inputReady")(function* (
				scope: IngestionScope,
			) {
				const input = yield* repository.getIntegrationInput(scope);
				return input !== null && (input.lot === "yank" || hasSealedDelivery(input));
			});
			/** Whether a delivery is stored, or has a copy that recovery can store. */
			const inputKept = Effect.fnUntraced(function* (scope: IngestionScope) {
				// The copy is cleared as the delivery is stored, so look for it first.
				const reservation = yield* repository.getPayloadReservation(scope, "admitted-envelope");
				return (reservation?.recoveryBytes ?? null) !== null || (yield* inputReady(scope));
			});
			const confirm = Effect.fn("IntegrationIngestion.confirm")(function* (
				scope: IngestionScope,
				batch: IngestionBatch,
			) {
				const run = yield* repository.getIngestionRunControl(scope);
				if (!run?.pins || !run.plan || run.pluginId === null) {
					return yield* Effect.void;
				}
				const chunk = yield* Schema.decodeEffect(Schema.fromJsonString(genericImportChunkSchema))(
					new TextDecoder().decode(
						yield* captures.read(scope, batch.captureId, INGESTION_CAPTURE_MAX_BYTES),
					),
				);
				const result = yield* genericIngestionBatchResult(scope, batch, chunk, run.pluginId).pipe(
					Effect.provideService(ImportsRepository, repository),
					Effect.provideService(DatabaseSession, database),
				);
				if (!result.confirmed.length) {
					return yield* Effect.void;
				}
				const state = yield* states.load(scope);
				if (
					state.workflowScriptId !== run.pins.scriptId ||
					!samePluginPin(state.pluginRevision, run.pins)
				) {
					return yield* new ImportRunError({
						message: "Integration confirmation does not match its retained pins",
					});
				}
				for (let part = 0, start = 0; start < result.confirmed.length; part++) {
					let end = start;
					let bytes = 2;
					while (end < result.confirmed.length) {
						const size =
							new TextEncoder().encode(stableStringify(result.confirmed[end])).length + 1;
						if (size > 32 * 1024) {
							return yield* new ImportRunError({
								message: "Integration confirmation operation exceeds its byte limit",
							});
						}
						if (end > start && bytes + size > 32 * 1024) {
							break;
						}
						bytes += size;
						end++;
					}
					const identity = sha256Base64Url(
						stableStringify([scope.runId, batch.id, batch.inputFingerprint, part]),
					);
					const id = `source-confirmation:${identity}`;
					const previous = (yield* repository.getIngestionRun(scope))?.activities.find(
						(activity) => activity.id === id,
					);
					if (previous?.state === "completed") {
						start = end;
						continue;
					}
					const attempt = previous?.completed ?? 0;
					const activity: IngestionActivity = {
						id,
						wait: null,
						parentId: null,
						exactTotal: null,
						state: "running",
						batchId: batch.id,
						kind: "finishing",
						completed: attempt,
						unit: kernelMessage("imports.unit.confirmation-attempts"),
						lastAdvancedAt: (yield* DateTime.nowAsDate).toISOString(),
					};
					yield* database.transaction(repository.putSettlementActivity(scope, activity));
					const input = yield* Schema.encodeEffect(integrationConfirmationWorkflowInputSchema)({
						plan: run.plan,
						ingestionConfirmation: {
							part,
							batchId: batch.id,
							runId: scope.runId,
							final: end === result.confirmed.length,
							inputFingerprint: batch.inputFingerprint,
							confirmed: result.confirmed.slice(start, end),
						},
					}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(JsonValue)));
					const completed = yield* sandbox
						.executeWorkflow({
							input,
							lane: "background",
							scriptId: state.workflowScriptId,
							...(state.pluginRevision ? { pluginRevision: state.pluginRevision } : {}),
							executionId: `${scope.runId}-confirmation-${identity}-${attempt}`,
							subject: {
								type: "user",
								userId: scope.userId,
								integrationRunId: scope.runId,
								integrationId: run.integrationId ?? undefined,
							},
						})
						.pipe(
							Effect.flatMap(
								Schema.decodeUnknownEffect(integrationConfirmationWorkflowResultSchema),
							),
							Effect.exit,
						);
					yield* database.transaction(
						repository.putSettlementActivity(scope, {
							...activity,
							completed: attempt + 1,
							lastAdvancedAt: (yield* DateTime.nowAsDate).toISOString(),
							state: Exit.isSuccess(completed) ? "completed" : "running",
						}),
					);
					if (Exit.isFailure(completed)) {
						return yield* new IntegrationConfirmationError({
							message: "Integration source confirmation did not complete",
						});
					}
					start = end;
				}
				return yield* Effect.void;
			});
			const reconcile = Effect.fn("IntegrationIngestion.reconcile")(function* (
				scope: IngestionScope,
				batch: IngestionBatch,
			) {
				return yield* reconcileGenericIngestionBatch(scope, batch).pipe(
					Effect.provideService(ImportsRepository, repository),
					Effect.provideService(IngestionCaptures, captures),
					Effect.provideService(DatabaseSession, database),
				);
			});
			/**
			 * Confirms every applied batch of a scheduled sync with its source; nothing waits for a delivery's outcome. Runs
			 * in a workflow body because each part is a sandbox workflow.
			 */
			const confirmBatches = Effect.fn("IntegrationIngestion.confirmBatches")(function* (
				scope: IngestionScope,
			) {
				const input = yield* repository.getIntegrationInput(scope);
				const batches = input?.lot === "yank" ? yield* repository.listBatches(scope) : [];
				for (const { data } of batches) {
					yield* confirm(scope, data);
				}
			});
			const settle = Effect.fn("IntegrationIngestion.settle")(function* (
				scope: IngestionScope,
				status: IngestionSettlementStatus,
				failureReason?: ImportRunFailureReason,
			) {
				const prepared = yield* execution.prepareSettlement({
					scope,
					status,
					reconcile: (batch) => reconcile(scope, batch),
				});
				if (prepared === null) {
					return false;
				}
				yield* confirmBatches(scope);
				return yield* execution.finishSettlement({
					scope,
					status: prepared,
					...(failureReason ? { failureReason } : {}),
				});
			});
			const start = Effect.fn("IntegrationIngestion.start")(function* (input: {
				startedAt: Date;
				scope: IngestionScope;
				integrationId: IntegrationId;
			}) {
				return yield* database.transaction(repository.startIntegrationIngestion(input));
			});
			/** Completes the target when the run ahead of this one settles, or at once when none is. */
			const awaitTurn = Effect.fn("IntegrationIngestion.awaitTurn")(function* (input: {
				scope: IngestionScope;
				target: DeferredCompletion;
				integrationId: IntegrationId;
			}) {
				yield* database.transaction(
					Effect.gen(function* () {
						if (!(yield* repository.awaitIntegrationTurn(input))) {
							yield* completions.complete(input.target, null);
						}
					}),
				);
			});
			const fail = Effect.fn("IntegrationIngestion.fail")(function* (
				scope: IngestionScope,
				reason: ImportRunFailureReason,
			) {
				return yield* settle(scope, "failed", reason);
			});
			const recordSourceIssue = Effect.fn("IntegrationIngestion.recordSourceIssue")(function* (
				scope: IngestionScope,
				issue: IngestionIssue,
			) {
				return yield* database.transaction(repository.recordIssue(scope, issue));
			});
			const release = Effect.fn("IntegrationIngestion.release")(function* (
				scope: IngestionScope,
				integration: IntegrationIngestionSource,
			) {
				const run = yield* repository.getIngestionRunControl(scope);
				if (!run || !["blocked", "pending"].includes(run.status)) {
					return false;
				}
				if (!(yield* inputReady(scope))) {
					yield* captures.recover(scope);
					if (!(yield* inputReady(scope))) {
						return false;
					}
				}
				if (run.plan && run.pins) {
					return run.status === "pending";
				}
				if (!integration.pluginInstallationId) {
					return false;
				}
				let prepared = yield* repository.getPreparedRelease(scope);
				if (!prepared) {
					const evaluated = yield* readiness.evaluateIntegration({
						userId: scope.userId,
						integrationId: integration.id,
						providerSlug: integration.provider,
						settings: integration.providerSpecifics,
						installationId: integration.pluginInstallationId,
					});
					if (!evaluated.readiness.ready || !evaluated.readiness.plan || !evaluated.script) {
						const { blockReasons } = evaluated.readiness;
						if (
							integration.lot !== "yank" &&
							blockReasons.length > 0 &&
							!jsonValueEquals(run.blockReasons, blockReasons)
						) {
							yield* repository.blockDelivery(scope, blockReasons);
						}
						return false;
					}
					const plan = evaluated.readiness.plan;
					const { script } = evaluated;
					if (plan.operation !== script.slug) {
						return yield* new ImportRunError({
							message: "Integration execution plan does not name its workflow",
						});
					}
					const pins = { ...evaluated.pins, executionId: `${scope.runId}-import` };
					const installation = yield* pluginSettings.forRevision({
						userId: scope.userId,
						pluginId: evaluated.source.pluginId,
						installationId: integration.pluginInstallationId,
						pluginRevisionId: evaluated.pins.pluginRevisionId,
					});
					if (!installation) {
						return yield* new ImportRunError({ message: "Plugin installation not found" });
					}
					const settingsSchema = installation.userSettingsSchema;
					const userSettings = settingsSchema
						? yield* resolveStoredPluginUserSettings(settingsSchema, installation.userSettings)
						: {};
					const integrationSettings = yield* Schema.decodeUnknownEffect(
						ImportIntegrationExecutionSettings,
					)({
						name: integration.name,
						minimumProgress: integration.minimumProgress,
						maximumProgress: integration.maximumProgress,
						providerSpecifics: integration.providerSpecifics,
					});
					yield* pinning.preRegister({
						scope,
						expectedPins: pins,
						scriptId: script.id,
						accountUserId: scope.userId,
						executionId: pins.executionId,
						executingUserId: scope.userId,
						pluginId: evaluated.source.pluginId,
						preparedRelease: {
							plan,
							entitlement: evaluated.source.entitlement,
							state: {
								namedArtifactPaths: {},
								workflowScriptId: script.id,
								source: integration.provider,
								pluginId: evaluated.source.pluginId,
								sourcePayload: { integrationId: integration.id },
								pluginInstallationId: integration.pluginInstallationId,
								executionSettings: { userSettings, integration: integrationSettings },
							},
						},
					});
					prepared = yield* repository.getPreparedRelease(scope);
				}
				const current = yield* repository.getIngestionRunControl(scope);
				if (!prepared || !current?.pins) {
					return false;
				}
				const pins = current.pins;
				yield* states.store({ scope, state: prepared.state });
				const released = yield* database.transaction(
					integration.lot === "yank"
						? repository.pinIngestion({ pins, scope, plan: prepared.plan })
						: repository.releaseDelivery({
								pins,
								scope,
								plan: prepared.plan,
								now: yield* DateTime.nowAsDate,
							}),
				);
				if (!released) {
					yield* execution.cleanup(scope);
				}
				return released;
			});
			/**
			 * Creates a delivery's run together with its encrypted envelope, so whatever `release` could not
			 * finish, recovery can. A delivery with a submission key that already names a run answers that
			 * run, or a conflict for another request. `release` says whether the caller still releases the run.
			 */
			const admitDelivery = Effect.fn("IntegrationIngestion.admitDelivery")(function* (
				integration: IntegrationIngestionSource,
				delivery: {
					readonly rawBody: string;
					readonly contentType: string;
					readonly submissionKey?: string | undefined;
				},
				failureReason?: ImportRunFailureReason,
			) {
				yield* admission.currentAccount(integration.userId);
				const acceptedAt = yield* DateTime.nowAsDate;
				const evaluated =
					integration.pluginInstallationId && !failureReason
						? yield* readiness
								.evaluateIntegration({
									userId: integration.userId,
									integrationId: integration.id,
									providerSlug: integration.provider,
									settings: integration.providerSpecifics,
									installationId: integration.pluginInstallationId,
								})
								.pipe(Effect.catchTag("IngestionReadinessError", () => Effect.succeed(null)))
						: null;
				const digest = sha256Base64Url(stableStringify([delivery.contentType, delivery.rawBody]));
				const created = {
					userId: integration.userId,
					runId: ImportRunId.make(yield* random.uuidV4()),
				};
				const envelope = failureReason
					? null
					: yield* states.sealEnvelope(created, {
							rawBody: delivery.rawBody,
							contentType: delivery.contentType,
						});
				const claimed = yield* database
					.transaction(
						Effect.gen(function* () {
							yield* repository.createDeliveryRun({
								...created,
								acceptedAt,
								failureReason,
								source: integration.provider,
								integrationId: integration.id,
								integrationLot: integration.lot,
								blockReasons: evaluated?.readiness.blockReasons ?? [],
								pluginInstallationId: integration.pluginInstallationId,
								inputSummary: {
									lot: integration.lot,
									integrationId: integration.id,
									provider: integration.provider,
								},
							});
							yield* admission.admitAccount(integration.userId);
							if (delivery.submissionKey !== undefined) {
								const claim = yield* repository.claimSubmission({
									digest,
									runId: created.runId,
									uploadTokenHash: null,
									userId: integration.userId,
									key: delivery.submissionKey,
									integrationId: integration.id,
								});
								if (claim !== null) {
									return yield* new SubmissionClaimed(claim);
								}
							}
							if (envelope) {
								yield* captures.reserve(envelope);
							}
							return null;
						}),
					)
					.pipe(Effect.catchTag("SubmissionClaimed", Effect.succeed));
				if (claimed) {
					if (claimed.digest !== digest) {
						return yield* new ImportConflictError({
							reason: { runId: claimed.runId, code: "submission-key-conflict" },
						});
					}
					const scope = { runId: claimed.runId, userId: integration.userId };
					const run = yield* repository.getIngestionRunControl(scope);
					const unreleased =
						!failureReason &&
						(run?.status === "blocked" || (run?.status === "pending" && run.plan === null));
					if (unreleased && !(yield* inputKept(scope))) {
						return yield* new ImportRunError({
							message: "The delivery's first request has not stored it",
						});
					}
					return { ...scope, release: unreleased };
				}
				if (!envelope) {
					yield* usage.importEnded(created);
					return { ...created, release: false };
				}
				if (!envelope.recoverable) {
					yield* captures
						.store(envelope)
						.pipe(
							Effect.onError(() =>
								repository
									.releaseSubmission(created)
									.pipe(
										Effect.andThen(fail(created, { code: "captured-input-unavailable" })),
										Effect.ignore,
									),
							),
						);
				}
				return { ...created, release: true };
			});
			const expire = Effect.fn("IntegrationIngestion.expire")(function* (scope: IngestionScope) {
				const expired = yield* repository.expireDelivery({ scope, now: yield* DateTime.nowAsDate });
				if (expired) {
					yield* usage.importEnded(scope);
					yield* execution.cleanup(scope);
				}
				return expired;
			});
			const recoverInput = Effect.fn("IntegrationIngestion.recoverInput")(function* (
				scope: IngestionScope,
			) {
				const run = yield* repository.getIngestionRunControl(scope);
				const input =
					run?.pluginInstallationId === null ? null : yield* repository.getIntegrationInput(scope);
				const delivered = input !== null && hasSealedDelivery(input);
				if (run?.pluginInstallationId !== null && !delivered && input?.lot !== "yank") {
					return yield* new ImportRunError({
						message: "Integration admitted envelope is not sealed",
					});
				}
				yield* captures.recover(scope);
				if (!run?.plan || !run.pins) {
					return yield* new ImportRunError({ message: "Integration execution plan is not pinned" });
				}
				const state = yield* states.load(scope);
				if (
					state.workflowScriptId !== run.pins.scriptId ||
					!samePluginPin(state.pluginRevision, run.pins) ||
					run.pins.executionId !== `${scope.runId}-import`
				) {
					return yield* new ImportRunError({
						message: "Integration executable input does not match its retained pins",
					});
				}
				return state;
			});
			const recoverable = Effect.fn("IntegrationIngestion.recoverable")(function* (input: {
				before: string;
				after: null | IngestionRecoveryCursor;
			}) {
				const rows = yield* repository.listIntegrationRecoveryRuns({
					after: input.after,
					limit: RECOVERY_PAGE_SIZE,
					before: DateTime.toDateUtc(DateTime.makeUnsafe(input.before)),
				});
				return {
					next: nextRecoveryCursor(rows.map(({ run }) => run)),
					runs: rows.flatMap(({ run }) =>
						run.integrationId
							? [
									{
										runId: ImportRunId.make(run.id),
										userId: UserId.make(run.userId),
										accountUserId: UserId.make(run.userId),
										integrationId: IntegrationId.make(run.integrationId),
									},
								]
							: [],
					),
				};
			});
			return {
				fail,
				start,
				settle,
				expire,
				release,
				awaitTurn,
				reconcile,
				inputReady,
				recoverable,
				recoverInput,
				admitDelivery,
				confirmBatches,
				recordSourceIssue,
				cleanup: execution.cleanup,
				findRun: repository.getRunById,
				isAbandoned: execution.isAbandoned,
				cancel: repository.cancelIngestion,
				runControl: repository.getIngestionRunControl,
				preparedRelease: repository.getPreparedRelease,
				captureRecoveryCutoff: repository.captureRecoveryCutoff,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
