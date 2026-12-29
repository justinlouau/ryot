import { expect } from "bun:test";

import { SandboxRunError } from "@ryot-io/contract/errors";
import { ExecutionFileStore } from "@ryot-io/sandbox/host/execution-files";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { it } from "@ryot-io/testing/effect-test";
import { Effect, Layer } from "effect";

import { IngestionPayloads } from "#modules/assets/storage/ingestion-payloads";
import { makeImportsRepositoryTestLayer } from "#modules/imports/repository.test-support";

import { ingestionArtifactGrants } from "./artifact-grants";
import { IngestionCaptures } from "./capture-service";
import { ingestionTestRun, ingestionTestScope } from "./ingestion.test-support";
import { ImportSourceStateStore, SOURCE_PAYLOAD_HANDLE } from "./runtime/source-state-store";

it.effect("grants an execution its stored files, and its handles only to their pinned owner", () =>
	Effect.gen(function* () {
		const reads: unknown[] = [];
		const run = ingestionTestRun();
		const ownerExecutionId = run.pins?.executionId ?? "";
		const dependencies = Layer.mergeAll(
			makeImportsRepositoryTestLayer({
				getStagingOwner: (userId, owner) =>
					Effect.succeed(
						userId === ingestionTestScope.userId && owner === ownerExecutionId ? run : null,
					),
			}),
			Layer.mock(IngestionCaptures)({
				resolveStaged: (scope, owner, handle) =>
					Effect.sync(() => {
						reads.push({ scope, owner, handle });
						return "/tmp/staged-input";
					}),
			}),
			Layer.mock(ImportSourceStateStore)({
				materializePayload: (scope) => Effect.succeed(`/tmp/payload-of-${scope.runId}`),
			}),
			Layer.mock(IngestionPayloads)({
				read: (payload) => Effect.succeed(Buffer.from(payload.locator)),
			}),
			Layer.mock(ExecutionFileStore)({
				resolveOutputs: () => Effect.die("Staged handles must not use temporary outputs"),
				materializeInput: (owner, checksum, load) =>
					Effect.map(
						load,
						(bytes) => `/tmp/${owner}/${checksum}/${new TextDecoder().decode(bytes)}`,
					),
			}),
		);
		yield* Effect.gen(function* () {
			const input = { artifactHandle: "staged-output" };
			const subject = { type: "user" as const, userId: ingestionTestScope.userId };
			const grants = {
				artifactOwnerExecutionId: ownerExecutionId,
				files: { original: { byteSize: 6, checksum: "sum", locator: "stored" } },
			};
			const files = {
				artifactOwnerExecutionId: ownerExecutionId,
				namedArtifactPaths: { original: `/tmp/${ownerExecutionId}/sum/stored` },
			};
			expect(yield* ingestionArtifactGrants(null, subject, grants)).toEqual(files);
			expect(yield* ingestionArtifactGrants(input, subject, grants)).toEqual({
				...files,
				artifactPath: "/tmp/staged-input",
			});
			const source = { artifactHandle: SOURCE_PAYLOAD_HANDLE };
			expect(yield* ingestionArtifactGrants(source, subject, grants)).toEqual({
				...files,
				artifactPath: `/tmp/payload-of-${ingestionTestScope.runId}`,
			});
			expect(reads).toEqual([
				{ owner: ownerExecutionId, scope: ingestionTestScope, handle: input.artifactHandle },
			]);
			for (const handle of [input, source]) {
				expect(
					(yield* Effect.exit(
						ingestionArtifactGrants(handle, subject, {
							...grants,
							artifactOwnerExecutionId: "another-owner",
						}),
					))._tag,
				).toBe("Failure");
				expect(
					(yield* Effect.exit(ingestionArtifactGrants(handle, { type: "system" }, grants)))._tag,
				).toBe("Failure");
			}
			expect(reads).toHaveLength(1);
		}).pipe(Effect.provideContext(yield* Layer.build(dependencies)));
	}),
);

it.effect(
	"materializes one durable capture under its retained root owner on every activity activation",
	() =>
		Effect.gen(function* () {
			const reads: unknown[] = [];
			const dependencies = Layer.mergeAll(
				makeImportsRepositoryTestLayer({
					getIngestionRunControl: () => Effect.succeed(ingestionTestRun()),
					getCapture: () =>
						Effect.succeed({
							ordinal: 64,
							id: "page-1",
							state: "sealed",
							checkpoint: null,
							phase: "collection",
							payload: { byteSize: 10, locator: "owned", checksum: "checksum" },
						}),
				}),
				Layer.mock(IngestionCaptures)({
					materialize: (scope, id, maxBytes) =>
						Effect.sync(() => {
							reads.push({ id, scope, maxBytes });
							return "/tmp/materialized-capture";
						}),
				}),
				Layer.mock(IngestionPayloads)({}),
				Layer.mock(ExecutionFileStore)({}),
				Layer.mock(ImportSourceStateStore)({}),
			);
			yield* Effect.gen(function* () {
				const input = {
					ingestionArtifact: { captureId: "page-1", runId: ingestionTestScope.runId },
				};
				const subject = { type: "user" as const, userId: ingestionTestScope.userId };
				const grants = { artifactOwnerExecutionId: "run-1-import" };
				expect(yield* ingestionArtifactGrants(input, subject, grants)).toEqual({
					...grants,
					namedArtifactPaths: {},
					artifactPath: "/tmp/materialized-capture",
				});
				yield* ingestionArtifactGrants(input, subject, grants);
				expect(reads).toEqual(
					Array.from({ length: 2 }, () => ({
						id: "page-1",
						scope: ingestionTestScope,
						maxBytes: 4 * 1024 * 1024,
					})),
				);
				assertExitFails(
					yield* ingestionArtifactGrants(input, subject, {
						artifactOwnerExecutionId: "another-root",
					}).pipe(Effect.exit),
					new SandboxRunError({
						kind: "invalid-input",
						message: "Ingestion artifact is not owned by this execution",
					}),
				);
				expect(reads).toHaveLength(2);
				const mergeInput = {
					ingestionArtifacts: {
						runId: ingestionTestScope.runId,
						captures: { left: "page-1", right: "page-2" },
					},
				};
				expect(yield* ingestionArtifactGrants(mergeInput, subject, grants)).toEqual({
					...grants,
					namedArtifactPaths: {
						left: "/tmp/materialized-capture",
						right: "/tmp/materialized-capture",
					},
				});
				yield* ingestionArtifactGrants(mergeInput, subject, grants);
				expect(reads.slice(2)).toEqual(
					Array.from({ length: 2 }, () =>
						["page-1", "page-2"].map((id) => ({
							id,
							scope: ingestionTestScope,
							maxBytes: 4 * 1024 * 1024,
						})),
					).flat(),
				);
				const beforeDenied = reads.length;
				expect(
					(yield* ingestionArtifactGrants(mergeInput, { type: "system" }, grants).pipe(Effect.exit))
						._tag,
				).toBe("Failure");
				expect(reads).toHaveLength(beforeDenied);
			}).pipe(Effect.provideContext(yield* Layer.build(dependencies)));
		}),
);

it.effect(
	"validates the entire capture selection before materializing and rejects admitted captures",
	() =>
		Effect.gen(function* () {
			const reads: string[] = [];
			const dependencies = Layer.mergeAll(
				makeImportsRepositoryTestLayer({
					getIngestionRunControl: (scope) =>
						Effect.succeed(scope.userId === ingestionTestScope.userId ? ingestionTestRun() : null),
					getCapture: (_scope, id) =>
						Effect.succeed(
							id === "missing"
								? null
								: {
										id,
										state: "sealed",
										checkpoint: null,
										phase: "collection",
										ordinal: id === "admitted" ? 0 : 64,
										payload: { byteSize: 10, locator: "owned", checksum: "checksum" },
									},
						),
				}),
				Layer.mock(IngestionCaptures)({
					materialize: (_scope, id) =>
						Effect.sync(() => {
							reads.push(id);
							return `/tmp/${id}`;
						}),
				}),
				Layer.mock(IngestionPayloads)({}),
				Layer.mock(ExecutionFileStore)({}),
				Layer.mock(ImportSourceStateStore)({}),
			);
			yield* Effect.gen(function* () {
				const subject = { type: "user" as const, userId: ingestionTestScope.userId };
				const grants = { artifactOwnerExecutionId: "run-1-import" };
				for (const id of ["missing", "admitted"]) {
					assertExitFails(
						yield* ingestionArtifactGrants(
							{
								ingestionArtifacts: {
									runId: ingestionTestScope.runId,
									captures: { right: id, left: "page-1" },
								},
							},
							subject,
							grants,
						).pipe(Effect.exit),
						new SandboxRunError({
							kind: "invalid-input",
							message: "Ingestion artifact is not owned by this execution",
						}),
					);
				}
				expect(reads).toEqual([]);
			}).pipe(Effect.provideContext(yield* Layer.build(dependencies)));
		}),
);
