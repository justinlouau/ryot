import { SandboxRunError } from "@ryot-io/contract/errors";
import { sha256Base64Url, sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Context, Effect, FileSystem, Layer, Path, PlatformError, Schema, Semaphore } from "effect";

import { SandboxHostConfig } from "./config";

const artifactHandlePattern = /^[A-Za-z0-9_-]+$/;
const SANDBOX_ARTIFACT_DIRECTORY = "ryot-sandbox-artifacts";

const hasSystemErrorReason = (error: unknown, reason: "NotFound") =>
	error instanceof PlatformError.PlatformError &&
	error.reason instanceof PlatformError.SystemError &&
	error.reason._tag === reason;

class SandboxArtifactNotFoundError extends Schema.TaggedError<
	SandboxArtifactNotFoundError,
	{ readonly brand: unique symbol }
>()("SandboxArtifactNotFoundError", { handle: Schema.String, message: Schema.String }) {}

const differentBytes = () =>
	new SandboxRunError({
		kind: "infrastructure",
		message: "Sandbox artifact destination contains different bytes",
	});

const materializeBytes = Effect.fn("sandbox.materializeArtifactBytes")(function* (
	bytes: Uint8Array,
	target: string,
) {
	const fs = yield* FileSystem.FileSystem;
	if (yield* fs.exists(target)) {
		const existing = yield* fs.readFile(target);
		if (sha256Hex(existing) !== sha256Hex(bytes)) {
			return yield* differentBytes();
		}
		yield* fs.chmod(target, 0o444);
		return void 0;
	}

	const path = yield* Path.Path;
	const temporaryDirectory = yield* fs.makeTempDirectory({
		directory: path.dirname(target),
		prefix: ".ryot-sandbox-artifact-",
	});
	const temporaryPath = path.join(temporaryDirectory, "artifact");
	yield* fs.writeFile(temporaryPath, bytes);
	yield* fs.chmod(temporaryPath, 0o444);
	yield* fs
		.link(temporaryPath, target)
		.pipe(
			Effect.catch(() =>
				fs
					.readFile(target)
					.pipe(
						Effect.filterOrFail(
							(existing) => sha256Hex(existing) === sha256Hex(bytes),
							differentBytes,
						),
					),
			),
		);
	yield* fs.remove(temporaryDirectory, { force: true, recursive: true });
	return void 0;
});

export class ExecutionFileStore extends Context.Service<ExecutionFileStore>()(
	"@ryot-io/sandbox/host/execution-files/ExecutionFileStore",
	{
		make: Effect.gen(function* () {
			const path = yield* Path.Path;
			const config = yield* SandboxHostConfig;
			const fs = yield* FileSystem.FileSystem;
			const loadLock = yield* Semaphore.make(1);
			const lifecycleLock = yield* Semaphore.make(1);
			const localTempRoot = yield* fs.realPath(config.tempDirectory).pipe(Effect.orDie);
			const root = path.join(localTempRoot, SANDBOX_ARTIFACT_DIRECTORY);
			yield* fs.makeDirectory(root, { recursive: true }).pipe(Effect.orDie);

			const ownerDirectory = (ownerExecutionId: string) =>
				path.join(root, sha256Hex(ownerExecutionId));
			const outputDirectory = (ownerExecutionId: string) =>
				path.join(ownerDirectory(ownerExecutionId), "outputs");
			const referenceDirectory = (ownerExecutionId: string, referenceExecutionId: string) =>
				path.join(ownerDirectory(ownerExecutionId), "references", sha256Hex(referenceExecutionId));

			const retain = Effect.fn("ExecutionFileStore.retain")(
				(ownerExecutionId: string, referenceExecutionId: string) =>
					lifecycleLock.withPermits(1)(
						fs.makeDirectory(referenceDirectory(ownerExecutionId, referenceExecutionId), {
							recursive: true,
						}),
					),
			);

			const release = Effect.fn("ExecutionFileStore.release")(
				(ownerExecutionId: string, referenceExecutionId: string) =>
					lifecycleLock.withPermits(1)(
						Effect.gen(function* () {
							const owner = ownerDirectory(ownerExecutionId);
							const references = path.join(owner, "references");
							yield* fs
								.remove(referenceDirectory(ownerExecutionId, referenceExecutionId), {
									force: true,
									recursive: true,
								})
								.pipe(
									Effect.catchIf(
										(error) => hasSystemErrorReason(error, "NotFound"),
										() => Effect.void,
									),
								);
							const remaining = yield* fs.readDirectory(references).pipe(
								Effect.catchIf(
									(error) => hasSystemErrorReason(error, "NotFound"),
									() => Effect.succeed([]),
								),
							);
							if (remaining.length === 0) {
								yield* fs.remove(owner, { force: true, recursive: true }).pipe(
									Effect.catchIf(
										(error) => hasSystemErrorReason(error, "NotFound"),
										() => Effect.void,
									),
								);
							}
						}),
					),
			);

			/**
			 * The path of an owner's stored input, loading its bytes only when this server doesn't hold them. The
			 * owner's own reference keeps the file until it is released, also after a restart that lost it.
			 */
			const materializeInput = Effect.fn("ExecutionFileStore.materializeInput")(function* <E, R>(
				ownerExecutionId: string,
				checksum: string,
				load: Effect.Effect<Uint8Array, E, R>,
			) {
				yield* retain(ownerExecutionId, ownerExecutionId);
				const directory = path.join(ownerDirectory(ownerExecutionId), "inputs");
				const target = path.join(directory, checksum);
				if (yield* fs.exists(target)) {
					return target;
				}
				// One load at a time, so steps that start together hold one copy of a large file in memory.
				return yield* loadLock.withPermits(1)(
					Effect.gen(function* () {
						if (yield* fs.exists(target)) {
							return target;
						}
						yield* fs.makeDirectory(directory, { recursive: true });
						yield* materializeBytes(yield* load, target).pipe(
							Effect.provideService(FileSystem.FileSystem, fs),
							Effect.provideService(Path.Path, path),
						);
						return target;
					}),
				);
			});

			const materializeOutputs = Effect.fn("ExecutionFileStore.materializeOutputs")(function* (
				ownerExecutionId: string,
				outputs: ReadonlyArray<Uint8Array>,
			) {
				if (outputs.length === 0) {
					return [];
				}
				const directory = outputDirectory(ownerExecutionId);
				yield* fs.makeDirectory(directory, { recursive: true });
				return yield* Effect.forEach(outputs, (bytes) =>
					Effect.gen(function* () {
						const contentHash = sha256Hex(bytes);
						const handle = sha256Base64Url(`${ownerExecutionId}\0${contentHash}`);
						yield* materializeBytes(bytes, path.join(directory, handle)).pipe(
							Effect.provideService(FileSystem.FileSystem, fs),
							Effect.provideService(Path.Path, path),
						);
						return handle;
					}),
				);
			});

			const resolveOutputs = Effect.fn("ExecutionFileStore.resolveOutputs")(function* (
				ownerExecutionId: string,
				handles: ReadonlyArray<string>,
			) {
				const directory = outputDirectory(ownerExecutionId);
				return yield* Effect.forEach(handles, (handle) =>
					Effect.gen(function* () {
						if (!artifactHandlePattern.test(handle)) {
							return yield* new SandboxArtifactNotFoundError({
								handle,
								message: `Sandbox artifact handle '${handle}' was not found`,
							});
						}
						const target = path.join(directory, handle);
						if (!(yield* fs.exists(target))) {
							return yield* new SandboxArtifactNotFoundError({
								handle,
								message: `Sandbox artifact handle '${handle}' was not found`,
							});
						}
						return target;
					}),
				);
			});

			return { retain, release, resolveOutputs, materializeInput, materializeOutputs };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
