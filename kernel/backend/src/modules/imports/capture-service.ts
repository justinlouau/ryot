import { INGESTION_CAPTURE_MAX_BYTES } from "@ryot-io/contract/modules/imports/ingestion";
import type {
	IngestionPayload,
	IngestionRun,
	IngestionScope,
} from "@ryot-io/contract/modules/imports/ingestion";
import { isTerminalImportRunStatus } from "@ryot-io/contract/modules/imports/schemas";
import { ImportRunId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { Context, Effect, Layer } from "effect";

import {
	ingestionPayloadDigest,
	IngestionPayloads,
} from "#modules/assets/storage/ingestion-payloads";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { DatabaseSession } from "#platform/db/session";

import { ImportsRepository } from "./repository";
import { ImportRunError, toWorkflowError } from "./runtime/workflow-errors";

const inactiveCaptureOwner = (run: null | Pick<IngestionRun, "failureReason">) =>
	new ImportRunError({
		message: "Ingestion capture owner is not active",
		...(run?.failureReason?.code === "package-identity-conflict"
			? { reason: run.failureReason }
			: {}),
	});

type PreparedCapture = CaptureInput & {
	readonly recoverable: boolean;
	readonly payload: IngestionPayload;
};

type CaptureInput = {
	readonly id: string;
	readonly ordinal: number;
	readonly maxBytes: number;
	readonly bytes: Uint8Array;
	readonly scope: IngestionScope;
	readonly checkpoint: JsonValue;
	readonly inputFingerprint?: string;
	readonly state: "sealed" | "captured";
	readonly phase: "collection" | "application";
};

export class IngestionCaptures extends Context.Service<IngestionCaptures>()(
	"@ryot-io/kernel-backend/modules/imports/capture-service/IngestionCaptures",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const payloads = yield* IngestionPayloads;
			const repository = yield* ImportsRepository;
			const admission = yield* makeAccountAdmission;
			/**
			 * Publishes a reserved payload. A retirement stops the publication; if it has already released the reservation
			 * then nothing else will remove the bytes this write just stored.
			 */
			const write = Effect.fn("IngestionCaptures.write")(
				function* (scope: IngestionScope, id: string, maxBytes: number, bytes: null | Uint8Array) {
					const run = yield* repository.getIngestionRunControl(scope);
					if (!run || !["pending", "blocked", "running"].includes(run.status)) {
						return yield* inactiveCaptureOwner(run);
					}
					const reservation = yield* repository.getPayloadReservation(scope, id);
					if (!reservation || reservation.released || reservation.ordinal === null) {
						return yield* new ImportRunError({
							message: "Ingestion payload reservation is unavailable",
						});
					}
					const existing = yield* repository.getCapture(scope, id);
					if (existing?.payload) {
						yield* payloads.read(existing.payload, maxBytes);
						return existing;
					}
					const capture = {
						id: reservation.id,
						ordinal: reservation.ordinal,
						payload: reservation.payload,
						state: reservation.captureState,
						phase: reservation.capturePhase,
						checkpoint: reservation.checkpoint,
					};
					return yield* Effect.uninterruptible(
						Effect.gen(function* () {
							yield* database.transaction(
								Effect.gen(function* () {
									yield* repository.startPayloadWrite(scope, id);
									yield* admission.admitAccount(scope.userId);
								}),
							);
							yield* payloads.read(reservation.payload, maxBytes).pipe(
								Effect.catchTag("IngestionPayloadError", (error) =>
									Effect.gen(function* () {
										if (error.kind !== "unavailable") {
											return yield* error;
										}
										const available =
											reservation.recoveryBytes !== null
												? Buffer.from(reservation.recoveryBytes, "base64")
												: bytes;
										return yield* available === null
											? payloads.read(reservation.payload, maxBytes)
											: payloads.write({
													maxBytes,
													bytes: available,
													payload: reservation.payload,
												});
									}),
								),
							);
							yield* database
								.transaction(
									Effect.gen(function* () {
										yield* repository.publishCapture(scope, capture);
										yield* repository.clearPayloadRecovery(scope, capture.id);
									}),
								)
								.pipe(
									Effect.tapError(() =>
										repository.getPayloadReservation(scope, id).pipe(
											Effect.flatMap((current) =>
												current?.released ? payloads.remove(reservation.payload) : Effect.void,
											),
											Effect.ignore,
										),
									),
								);
							return capture;
						}),
					);
				},
				(effect) => effect.pipe(Effect.mapError(toWorkflowError)),
			);
			/** Describes a capture for `reserve` and `store`; `recoverable` says whether its reservation keeps a copy. */
			const prepare = Effect.fn("IngestionCaptures.prepare")(function* (input: CaptureInput) {
				if (input.bytes.byteLength > input.maxBytes) {
					return yield* new ImportRunError({ message: "Ingestion capture exceeds its byte limit" });
				}
				return {
					...input,
					payload: yield* payloads.describe(input),
					recoverable: input.bytes.byteLength <= INGESTION_CAPTURE_MAX_BYTES,
				};
			});
			/** Records a capture in the caller's transaction, before any of it is stored. */
			const reserve = Effect.fn("IngestionCaptures.reserve")(function* (capture: PreparedCapture) {
				yield* repository.reservePayload(capture.scope, {
					id: capture.id,
					payload: capture.payload,
					ordinal: capture.ordinal,
					captureState: capture.state,
					capturePhase: capture.phase,
					checkpoint: capture.checkpoint,
					inputFingerprint: capture.inputFingerprint ?? ingestionPayloadDigest(capture.bytes),
					recoveryBytes: capture.recoverable ? Buffer.from(capture.bytes).toString("base64") : null,
				});
				yield* admission.admitAccount(capture.scope.userId);
			});
			const store = Effect.fn("IngestionCaptures.store")(function* (capture: PreparedCapture) {
				return yield* write(capture.scope, capture.id, capture.maxBytes, capture.bytes);
			});
			const publish = Effect.fn("IngestionCaptures.publish")(function* (input: CaptureInput) {
				const run = yield* repository.getIngestionRunControl(input.scope);
				if (!run || !["pending", "blocked", "running"].includes(run.status)) {
					return yield* inactiveCaptureOwner(run);
				}
				const capture = yield* prepare(input);
				yield* database.transaction(reserve(capture));
				return yield* store(capture);
			});
			const read = Effect.fn("IngestionCaptures.read")(function* (
				scope: IngestionScope,
				id: string,
				maxBytes: number,
			) {
				const capture = yield* repository.getCapture(scope, id);
				if (!capture?.payload) {
					return yield* new ImportRunError({
						message: "Ingestion capture is unavailable",
						reason: { code: "captured-input-unavailable" },
					});
				}
				return yield* payloads.read(capture.payload, maxBytes);
			});
			const resume = Effect.fn("IngestionCaptures.resume")(function* (
				input: Omit<CaptureInput, "bytes" | "inputFingerprint">,
			) {
				const run = yield* repository.getIngestionRunControl(input.scope);
				if (!run || !["pending", "blocked", "running"].includes(run.status)) {
					return yield* inactiveCaptureOwner(run);
				}
				const reservation = yield* repository.getPayloadReservation(input.scope, input.id);
				if (!reservation) {
					return null;
				}
				if (
					reservation.released ||
					reservation.retiring ||
					reservation.ordinal !== input.ordinal ||
					reservation.captureState !== input.state ||
					reservation.capturePhase !== input.phase ||
					!jsonValueEquals(reservation.checkpoint, input.checkpoint)
				) {
					return yield* new ImportRunError({
						message: "Ingestion payload reservation identity changed",
					});
				}
				return yield* write(input.scope, input.id, input.maxBytes, null).pipe(
					Effect.tap(
						Effect.fnUntraced(function* (capture) {
							if (!capture.payload) {
								return yield* new ImportRunError({ message: "Ingestion capture is unavailable" });
							}
							return yield* payloads.read(capture.payload, input.maxBytes);
						}),
					),
					Effect.mapError(toWorkflowError),
				);
			});
			const stage = Effect.fn("IngestionCaptures.stage")(function* (input: {
				bytes: Uint8Array;
				outputIndex: number;
				scope: IngestionScope;
				ownerExecutionId: string;
				workflowExecutionId: string;
				activityExecutionId: string;
			}) {
				const run = yield* repository.getIngestionRunControl(input.scope);
				if (!run || !["pending", "blocked", "running"].includes(run.status)) {
					return yield* inactiveCaptureOwner(run);
				}
				if (input.bytes.byteLength > INGESTION_CAPTURE_MAX_BYTES) {
					return yield* new ImportRunError({ message: "Staged artifact exceeds its byte limit" });
				}
				const id = `staged-${ingestionPayloadDigest(
					stableStringify([
						input.scope,
						input.ownerExecutionId,
						input.workflowExecutionId,
						input.activityExecutionId,
						input.outputIndex,
					]),
				)}`;
				const proposed = yield* payloads.describe({ ...input, id });
				const reservation = yield* database.transaction(
					repository.reservePayload(input.scope, {
						id,
						ordinal: null,
						payload: proposed,
						captureState: "sealed",
						capturePhase: "collection",
						inputFingerprint: proposed.checksum,
						stagingExecutionId: input.workflowExecutionId,
						checkpoint: { ownerExecutionId: input.ownerExecutionId },
						recoveryBytes: Buffer.from(input.bytes).toString("base64"),
					}),
				);
				if (reservation.recoveryBytes === null) {
					return yield* new ImportRunError({ message: "Staged ingestion bytes are unavailable" });
				}
				return id;
			});
			const readStaged = Effect.fn("IngestionCaptures.readStaged")(function* (
				scope: IngestionScope,
				ownerExecutionId: string,
				handle: string,
			) {
				const reservation = yield* repository.getPayloadReservation(scope, handle);
				if (
					reservation?.ordinal !== null ||
					reservation.released ||
					reservation.retiring ||
					!jsonValueEquals(reservation.checkpoint, { ownerExecutionId })
				) {
					return yield* new ImportRunError({ message: "Staged ingestion artifact is unavailable" });
				}
				if (reservation.recoveryBytes === null) {
					return yield* new ImportRunError({ message: "Staged ingestion bytes are unavailable" });
				}
				const bytes = Buffer.from(reservation.recoveryBytes, "base64");
				if (
					bytes.byteLength > INGESTION_CAPTURE_MAX_BYTES ||
					bytes.byteLength !== reservation.payload.byteSize ||
					ingestionPayloadDigest(bytes) !== reservation.payload.checksum
				) {
					return yield* new ImportRunError({ message: "Staged ingestion checksum changed" });
				}
				return bytes;
			});
			const resolveStaged = Effect.fn("IngestionCaptures.resolveStaged")(function* (
				scope: IngestionScope,
				ownerExecutionId: string,
				handle: string,
			) {
				return yield* payloads.writeTemporary(yield* readStaged(scope, ownerExecutionId, handle));
			});
			const stopWrites = Effect.fn("IngestionCaptures.stopWrites")(function* (input: {
				runId?: IngestionScope["runId"];
				userId: IngestionScope["userId"];
			}) {
				yield* database.transaction(repository.stopPayloadWrites(input));
			});
			const cleanup = Effect.fn("IngestionCaptures.cleanup")(function* (scope: IngestionScope) {
				const run = yield* repository.getIngestionRunControl(scope);
				if (!run || !isTerminalImportRunStatus(run.status)) {
					return;
				}
				yield* stopWrites(scope);
				for (const { reservation } of yield* repository.listPayloadReservations(scope)) {
					if (!reservation.released) {
						yield* payloads.remove(reservation.payload);
					}
					yield* repository.releasePayloadReservation(scope, reservation.id);
					yield* repository.releaseCapture(scope, reservation.id);
				}
			});
			const materialize = Effect.fn("IngestionCaptures.materialize")(function* (
				scope: IngestionScope,
				id: string,
				maxBytes: number,
			) {
				const capture = yield* repository.getCapture(scope, id);
				if (!capture?.payload) {
					return yield* new ImportRunError({
						message: "Ingestion capture is unavailable",
						reason: { code: "captured-input-unavailable" },
					});
				}
				return yield* payloads.materialize(capture.payload, maxBytes);
			});
			const retire = Effect.fn("IngestionCaptures.retire")(function* (input: {
				runId?: IngestionScope["runId"];
				userId: IngestionScope["userId"];
			}) {
				yield* stopWrites(input);
				for (const { runId, reservation } of yield* repository.listPayloadReservations(input)) {
					if (!reservation.released) {
						yield* payloads.remove(reservation.payload);
					}
					yield* repository.releasePayloadReservation(
						{ userId: input.userId, runId: ImportRunId.make(runId) },
						reservation.id,
					);
				}
			});
			const recover = Effect.fn("IngestionCaptures.recover")(function* (scope: IngestionScope) {
				const run = yield* repository.getIngestionRunControl(scope);
				if (!run || !["pending", "blocked", "running"].includes(run.status)) {
					return yield* inactiveCaptureOwner(run);
				}
				for (const { reservation } of yield* repository.listPayloadReservations(scope)) {
					if (
						!reservation.released &&
						reservation.ordinal !== null &&
						reservation.recoveryBytes !== null
					) {
						yield* write(scope, reservation.id, INGESTION_CAPTURE_MAX_BYTES, null);
					}
				}
				return yield* Effect.void;
			});
			return {
				read,
				stage,
				store,
				retire,
				resume,
				prepare,
				publish,
				reserve,
				cleanup,
				recover,
				stopWrites,
				readStaged,
				materialize,
				resolveStaged,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(Layer.mergeAll(ImportsRepository.layer, IngestionPayloads.layer)),
	);
}
