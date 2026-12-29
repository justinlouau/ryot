import { expect } from "bun:test";

import { BackupConflict } from "@ryot-io/contract/modules/backups/schemas";
import { BackupRunId, UserId } from "@ryot-io/contract/schema/brands";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { layer } from "@ryot-io/testing/effect-test";
import { Effect, Layer } from "effect";

import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";

import { BackupsRepository } from "./repository";

layer(BackupsRepository.layer.pipe(Layer.provide(revisionDatabaseLayer)))((test) => {
	test.effect(
		"scopes run mutations to their owner and preserves start time and progress on replay",
		() =>
			Effect.gen(function* () {
				const repository = yield* BackupsRepository;
				const userId = UserId.make("owner");
				const other = UserId.make("recipient");
				const run = yield* repository.createRun({ userId, kind: "restore" });
				const own = { userId, runId: run.id };
				const mismatches = [
					{ userId: other, runId: run.id },
					{ userId, runId: BackupRunId.make("missing") },
				];
				for (const mismatch of mismatches) {
					expect(yield* repository.markRunRunning(mismatch)).toBeNull();
				}
				const started = yield* repository.markRunRunning(own);
				expect(started?.startedAt).toBeString();
				yield* repository.updateProgress({ ...own, progress: 90 });
				for (const foreign of mismatches) {
					expect(yield* repository.updateProgress({ ...foreign, progress: 10 })).toBeNull();
					expect(yield* repository.completeRun(foreign)).toBeNull();
					expect(
						yield* repository.failRun({
							...foreign,
							failure: { operation: "restore", code: "unexpected-failure" },
						}),
					).toBeNull();
				}
				expect(yield* repository.markRunRunning({ ...own, progress: 5 })).toMatchObject({
					progress: 90,
					startedAt: started?.startedAt,
				});
			}),
	);

	test.effect("translates the concurrent active-run insert loser to Conflict", () =>
		Effect.gen(function* () {
			const repository = yield* BackupsRepository;
			const userId = UserId.make("recipient");
			const exits = yield* Effect.forEach(
				[
					repository.createRun({ userId, kind: "export" }),
					repository.createRun({ userId, kind: "restore" }),
				],
				Effect.exit,
				{ concurrency: "unbounded" },
			);
			expect(exits.filter((exit) => exit._tag === "Success")).toHaveLength(1);
			const failure = exits.find((exit) => exit._tag === "Failure");
			expect(failure?._tag).toBe("Failure");
			if (failure?._tag === "Failure") {
				assertExitFails(failure, new BackupConflict({ reason: { code: "active-run-exists" } }));
			}
		}),
	);
});
