import { SandboxRunError } from "@ryot-io/contract/errors";
import { INGESTION_CAPTURE_MAX_BYTES } from "@ryot-io/contract/modules/imports/ingestion";
import {
	type SandboxExecutionSubject,
	sandboxSubjectUserId,
} from "@ryot-io/contract/modules/scripts/schemas";
import { ImportRunId } from "@ryot-io/contract/schema/brands";
import { ingestionArtifactsSchema } from "@ryot-io/plugin-backend-sdk/imports";
import { ExecutionFileStore } from "@ryot-io/sandbox/host/execution-files";
import type { SandboxExecutionGrants } from "@ryot-io/sandbox/host/invocation";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { Effect, Schema } from "effect";

import { IngestionPayloads } from "#modules/assets/storage/ingestion-payloads";
import type { ScriptExecutionGrants } from "#modules/scripts/executions/workflow-payload";

import { IngestionCaptures } from "./capture-service";
import { ImportsRepository } from "./repository";
import { ImportSourceStateStore, SOURCE_PAYLOAD_HANDLE } from "./runtime/source-state-store";

const requestedArtifacts = Effect.fn("imports.requestedArtifacts")(function* (
	input: unknown,
	subject: SandboxExecutionSubject,
	grants: undefined | ScriptExecutionGrants,
) {
	if (!isObjectRecord(input)) {
		return {};
	}
	if (typeof input["artifactHandle"] === "string") {
		if (!grants?.artifactOwnerExecutionId) {
			return yield* new SandboxRunError({
				kind: "invalid-input",
				message: "Artifact owner is unavailable",
			});
		}
		const handle = input["artifactHandle"];
		if (handle === SOURCE_PAYLOAD_HANDLE || handle.startsWith("staged-")) {
			if (subject.type === "system") {
				return yield* new SandboxRunError({
					kind: "invalid-input",
					message: "Staged artifact owner is unavailable",
				});
			}
			const userId = sandboxSubjectUserId(subject);
			if (!userId) {
				return yield* new SandboxRunError({
					kind: "invalid-input",
					message: "Staged artifact owner is unavailable",
				});
			}
			const repository = yield* ImportsRepository;
			const run = yield* repository.getStagingOwner(userId, grants.artifactOwnerExecutionId);
			if (run?.status !== "running") {
				return yield* new SandboxRunError({
					kind: "invalid-input",
					message: "Staged artifact is not owned by this execution",
				});
			}
			const scope = { userId, runId: ImportRunId.make(run.id) };
			const artifactPath =
				handle === SOURCE_PAYLOAD_HANDLE
					? yield* (yield* ImportSourceStateStore).materializePayload(scope)
					: yield* (yield* IngestionCaptures).resolveStaged(
							scope,
							grants.artifactOwnerExecutionId,
							handle,
						);
			return { artifactPath };
		}
		const artifacts = yield* ExecutionFileStore;
		const [artifactPath] = yield* artifacts.resolveOutputs(grants.artifactOwnerExecutionId, [
			handle,
		]);
		return artifactPath ? { artifactPath } : {};
	}
	if (!isObjectRecord(input["ingestionArtifact"]) && !isObjectRecord(input["ingestionArtifacts"])) {
		return {};
	}
	const single = input["ingestionArtifact"];
	const multiple = input["ingestionArtifacts"];
	if (single !== undefined && multiple !== undefined) {
		return yield* new SandboxRunError({
			kind: "invalid-input",
			message: "Ingestion artifact scope is invalid",
		});
	}
	const request = isObjectRecord(single) ? single : multiple;
	if (!isObjectRecord(request)) {
		return {};
	}
	const { runId } = request;
	const entries: Array<[string, string]> = [];
	if (isObjectRecord(single)) {
		if (typeof single["captureId"] !== "string") {
			return yield* new SandboxRunError({
				kind: "invalid-input",
				message: "Ingestion artifact scope is invalid",
			});
		}
		entries.push(["", single["captureId"]]);
	} else {
		const selection = yield* Schema.decodeUnknownEffect(ingestionArtifactsSchema)(multiple).pipe(
			Effect.mapError(
				() =>
					new SandboxRunError({
						kind: "invalid-input",
						message: "Ingestion artifact scope is invalid",
					}),
			),
		);
		entries.push(...Object.entries(selection.captures));
	}
	if (typeof runId !== "string" || subject.type === "system") {
		return yield* new SandboxRunError({
			kind: "invalid-input",
			message: "Ingestion artifact scope is invalid",
		});
	}
	const userId = sandboxSubjectUserId(subject);
	if (!userId) {
		return yield* new SandboxRunError({
			kind: "invalid-input",
			message: "Ingestion artifact requires an account owner",
		});
	}
	const scope = { userId, runId: ImportRunId.make(runId) };
	const repository = yield* ImportsRepository;
	const run = yield* repository.getIngestionRunControl(scope);
	if (run?.status !== "running" || run.pins?.executionId !== grants?.artifactOwnerExecutionId) {
		return yield* new SandboxRunError({
			kind: "invalid-input",
			message: "Ingestion artifact is not owned by this execution",
		});
	}
	for (const [, captureId] of entries) {
		const capture = yield* repository.getCapture(scope, captureId);
		if (!capture || capture.ordinal < 64) {
			return yield* new SandboxRunError({
				kind: "invalid-input",
				message: "Ingestion artifact is not owned by this execution",
			});
		}
	}
	const captures = yield* IngestionCaptures;
	const namedArtifactPaths: Record<string, string> = {};
	for (const [key, captureId] of entries) {
		const artifactPath = yield* captures.materialize(scope, captureId, INGESTION_CAPTURE_MAX_BYTES);
		if (single !== undefined) {
			return { artifactPath };
		}
		Object.defineProperty(namedArtifactPaths, key, { enumerable: true, value: artifactPath });
	}
	return { namedArtifactPaths };
});

/** Puts the files a run may read on this server, just before it starts: its execution's stored files and those its input names. */
export const ingestionArtifactGrants = Effect.fn("imports.ingestionArtifactGrants")(function* (
	input: unknown,
	subject: SandboxExecutionSubject,
	grants: undefined | ScriptExecutionGrants,
) {
	const requested: SandboxExecutionGrants = yield* requestedArtifacts(input, subject, grants);
	if (!grants) {
		return requested;
	}
	const { artifactOwnerExecutionId } = grants;
	const artifacts = yield* ExecutionFileStore;
	const payloads = yield* IngestionPayloads;
	const files = yield* Effect.forEach(Object.entries(grants.files ?? {}), ([key, payload]) =>
		artifacts
			.materializeInput(
				artifactOwnerExecutionId,
				payload.checksum,
				payloads.read(payload, payload.byteSize),
			)
			.pipe(Effect.map((path) => [key, path] as const)),
	);
	return {
		...requested,
		artifactOwnerExecutionId,
		namedArtifactPaths: { ...Object.fromEntries(files), ...requested.namedArtifactPaths },
	};
});
