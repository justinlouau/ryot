import type {
	UserLifecycleOperationFailure,
	UserResetResult,
} from "@ryot-io/contract/modules/instance-admin/user-lifecycle";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { Context, DateTime, Effect, Layer, Option, Result } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { asUnexpected } from "#lib/domain/logged-rejection";
import { AuthService } from "#modules/accounts/auth/service";
import { UserBootstrap } from "#modules/accounts/provisioning/bootstrap";
import { bootstrapUser } from "#modules/accounts/provisioning/job";
import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { IngestionExecution } from "#modules/imports/execution-service";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { DatabaseSession } from "#platform/db/session";
import { type JobContext, registerJobHandler } from "#platform/jobs/worker";
import { WorkflowAccounts } from "#platform/workflow/account";
import { WorkflowExecutionNotifications } from "#platform/workflow/execution-notifications";
import { WorkflowExecutionStatus } from "#platform/workflow/execution-status";
import { interruptExecutionAndWait } from "#platform/workflow/interruption";

import { UserLifecycleRepository } from "./repository";
import { UserLifecycleJob } from "./service";

export class UserLifecycleJobOperations extends Context.Service<UserLifecycleJobOperations>()(
	"@ryot-io/kernel-backend/modules/accounts/lifecycle/job/UserLifecycleJobOperations",
	{
		make: Effect.gen(function* () {
			const auth = yield* AuthService;
			const database = yield* DatabaseSession;
			const repository = yield* UserLifecycleRepository;
			const objectStorage = yield* ObjectStorageService;
			const engine = yield* WorkflowEngine;
			const statuses = yield* WorkflowExecutionStatus;
			const notifications = yield* WorkflowExecutionNotifications;
			const admission = yield* makeAccountAdmission;
			const bootstrap = yield* UserBootstrap;
			const accounts = yield* WorkflowAccounts;
			const ingestion = yield* IngestionExecution;
			const requests = yield* EnrichmentRequests;

			const requireOperation = (operationId: string) =>
				repository.getInternalById(operationId).pipe(
					Effect.filterOrElse(
						(operation): operation is NonNullable<typeof operation> => operation !== null,
						() => Effect.die("User lifecycle operation was not found"),
					),
				);

			const purgeApiKeyCaches = (operationId: string) =>
				asUnexpected(
					Effect.flatMap(repository.getInternalById(operationId), (row) =>
						row ? auth.purgeUserApiKeyCaches(row.operation.userId) : Effect.void,
					),
					"User lifecycle API-key cache purge failed",
				);

			const begin = (operationId: string) =>
				asUnexpected(
					Effect.gen(function* () {
						const operation = yield* repository.markRunning(operationId);
						if (!operation || operation.operation.status === "failed") {
							return null;
						}
						return operation.operation.kind;
					}),
					"User lifecycle operation could not start",
				);

			const cleanupObjects = (operationId: string) =>
				asUnexpected(
					Effect.gen(function* () {
						const operation = yield* requireOperation(operationId);
						for (const identity of yield* accounts.listActive(operation.operation.userId)) {
							yield* interruptExecutionAndWait(identity).pipe(
								Effect.provideService(WorkflowEngine, engine),
								Effect.provideService(WorkflowExecutionStatus, statuses),
								Effect.provideService(WorkflowExecutionNotifications, notifications),
							);
						}
						yield* ingestion.retire({ userId: operation.operation.userId });
						yield* Effect.forEach(operation.metadata.locators, objectStorage.deleteObject, {
							discard: true,
							concurrency: 1,
						});
						return yield* Effect.void;
					}),
					"User-owned object cleanup failed",
				);

			const deleteDatabaseUser = (operationId: string) =>
				asUnexpected(
					Effect.gen(function* () {
						const operation = yield* requireOperation(operationId);
						if (operation.databaseCleanupCompletedAt !== null) {
							return yield* Effect.void;
						}
						const { userId } = operation.operation;
						yield* database.transaction(
							Effect.andThen(requests.cancelForAccount(userId), repository.deleteUserData(userId)),
						);
						yield* repository.markDatabaseCleanupCompleted(operationId);
						return yield* Effect.void;
					}),
					"User database cleanup failed",
				);

			const recreateResetUser = (operationId: string) =>
				asUnexpected(
					Effect.gen(function* () {
						const operation = yield* requireOperation(operationId);
						if (
							operation.operation.kind !== "reset" ||
							operation.databaseCleanupCompletedAt === null
						) {
							return yield* Effect.die("Reset recreation started before database cleanup");
						}
						const { metadata } = operation;
						const disabledAt = yield* DateTime.nowAsDate;
						let identity = yield* repository.loadRecreatedIdentity(operation.operation.userId);
						if (!identity) {
							yield* auth.createAuthUser({
								disabledAt,
								name: metadata.user.name,
								email: metadata.user.email,
								id: operation.operation.userId,
								emailVerified: metadata.user.emailVerified,
							});
							identity = yield* repository.loadRecreatedIdentity(operation.operation.userId);
						}
						yield* auth.updateAuthUserDisabled(operation.operation.userId, {
							disabledAt,
							updatedAt: yield* DateTime.nowAsDate,
						});
						if (
							!identity ||
							identity.user.email.toLowerCase() !== metadata.user.email.toLowerCase()
						) {
							return yield* Effect.die("Reset user identity could not be recreated");
						}

						const oidc = metadata.accounts.find((account) => account.providerId === "oidc");
						if (
							oidc &&
							!identity.accounts.some(
								(account) => account.providerId === "oidc" && account.accountId === oidc.accountId,
							)
						) {
							yield* auth.linkAuthAccount({
								providerId: "oidc",
								accountId: oidc.accountId,
								id: metadata.recreatedAccountId,
								userId: operation.operation.userId,
							});
						}

						return operation.operation.userId;
					}),
					"Reset user recreation failed",
				);

			const bootstrapResetUser = (userId: UserId) =>
				asUnexpected(
					Effect.gen(function* () {
						const accountUserId = yield* admission.currentAccount(userId);
						yield* bootstrapUser(userId, accountUserId).pipe(
							Effect.provideService(UserBootstrap, bootstrap),
						);
					}),
					"Reset user bootstrap failed",
				);

			const finishResetUser = (operationId: string) =>
				asUnexpected(
					Effect.gen(function* () {
						const operation = yield* requireOperation(operationId);
						const { metadata } = operation;
						const resetUrl = metadata.usesLocalAuth
							? (yield* auth.requestPasswordResetLink(metadata.user.email)).resetUrl
							: null;
						return { resetUrl, email: metadata.user.email, userId: operation.operation.userId };
					}),
					"Reset user completion failed",
				);

			const complete = (operationId: string, result: null | UserResetResult) =>
				asUnexpected(
					database.transaction(repository.markCompleted(operationId, result)).pipe(Effect.asVoid),
					"User lifecycle completion could not be recorded",
				);
			const fail = (operationId: string, failure: UserLifecycleOperationFailure) =>
				asUnexpected(
					repository.markFailed(operationId, failure),
					"User lifecycle failure could not be recorded",
				);
			return {
				fail,
				begin,
				complete,
				cleanupObjects,
				finishResetUser,
				purgeApiKeyCaches,
				recreateResetUser,
				bootstrapResetUser,
				deleteDatabaseUser,
			};
		}),
	},
) {}

export const UserLifecycleJobOperationsLive = Layer.effect(
	UserLifecycleJobOperations,
	UserLifecycleJobOperations.make,
);

// Each step is idempotent, so a retried job resumes where the last attempt stopped. Only the last
// attempt records a failure, after which the operation can be requested again.
export const runUserLifecycleJob = Effect.fn("UserLifecycleJob")(function* (
	payload: typeof UserLifecycleJob.payload.Type,
	job: JobContext,
) {
	yield* Effect.annotateCurrentSpan({ jobId: job.id, operationId: payload.operationId });
	const operations = yield* UserLifecycleJobOperations;
	const step = Effect.fnUntraced(function* <A, E>(
		effect: Effect.Effect<A, E>,
		code: UserLifecycleOperationFailure["code"],
	) {
		const result = yield* Effect.result(effect);
		if (Result.isSuccess(result)) {
			return Option.some(result.success);
		}
		if (job.attempt < UserLifecycleJob.maxAttempts) {
			return yield* Effect.fail(result.failure);
		}
		yield* operations.fail(payload.operationId, { code });
		return Option.none<A>();
	});

	const purged = yield* step(
		operations.purgeApiKeyCaches(payload.operationId),
		"operation-start-failed",
	);
	if (Option.isNone(purged)) {
		return;
	}
	const started = yield* step(operations.begin(payload.operationId), "operation-start-failed");
	if (Option.isNone(started) || started.value === null) {
		return;
	}
	const cleaned = yield* step(
		operations.cleanupObjects(payload.operationId),
		"object-cleanup-failed",
	);
	if (Option.isNone(cleaned)) {
		return;
	}
	const deleted = yield* step(
		operations.deleteDatabaseUser(payload.operationId),
		"database-cleanup-failed",
	);
	if (Option.isNone(deleted)) {
		return;
	}
	let resetResult: null | UserResetResult = null;
	if (started.value === "reset") {
		const finished = yield* step(
			Effect.gen(function* () {
				const userId = yield* operations.recreateResetUser(payload.operationId);
				yield* operations.bootstrapResetUser(userId);
				return yield* operations.finishResetUser(payload.operationId);
			}),
			"reset-user-recreation-failed",
		);
		if (Option.isNone(finished)) {
			return;
		}
		resetResult = finished.value;
	}
	yield* step(operations.complete(payload.operationId, resetResult), "operation-completion-failed");
});

export const UserLifecycleJobLive = registerJobHandler(UserLifecycleJob, runUserLifecycleJob);
