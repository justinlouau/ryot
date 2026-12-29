import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { layer, withLayer } from "@ryot-io/testing/effect-test";
import { sha256Base64Url, sha256Hex } from "@ryot-io/ts-utils/crypto";
import { Context, Effect, FileSystem, Layer, Path } from "effect";

import { ExecutionFileStore } from "./execution-files";
import { makeSandboxHostConfigLayer } from "./host.test-support";

class ArtifactRoot extends Context.Service<ArtifactRoot, string>()(
	"@ryot-io/sandbox/host/execution-files.test/ArtifactRoot",
) {}

const artifactStoreLayer = Layer.unwrap(
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const temporaryRoot = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-sandbox-artifacts-" });
		const root = yield* fs.realPath(temporaryRoot);
		return ExecutionFileStore.layer.pipe(
			Layer.provideMerge(makeSandboxHostConfigLayer({ tempDirectory: root })),
			Layer.merge(Layer.succeed(ArtifactRoot, root)),
		);
	}),
).pipe(Layer.provideMerge(BunServices.layer));

layer(artifactStoreLayer)((test) => {
	test.effect(
		"preserves ordered owner-derived handles and immutable bytes for an output batch",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const store = yield* ExecutionFileStore;
				const first = new Uint8Array([1, 2, 3]);
				const outputs = [first, new Uint8Array(), new Uint8Array([4, 5]), first];
				const expected = outputs.map((bytes) =>
					sha256Base64Url(`batch-owner\0${sha256Hex(bytes)}`),
				);
				const handles = yield* store.materializeOutputs("batch-owner", outputs);
				expect(handles).toEqual(expected);
				expect(yield* store.materializeOutputs("batch-owner", outputs)).toEqual(expected);
				first.fill(0);
				const paths = yield* store.resolveOutputs("batch-owner", handles);
				expect(
					yield* Effect.forEach(paths, (target) =>
						fs.readFile(target).pipe(Effect.map(Array.from)),
					),
				).toEqual([[1, 2, 3], [], [4, 5], [1, 2, 3]]);
				expect((yield* Effect.exit(store.resolveOutputs("other-owner", handles)))._tag).toBe(
					"Failure",
				);
			}),
	);
});

const harness = withLayer(artifactStoreLayer);

harness.effect("keeps opaque output handles while any workflow reference remains", () =>
	Effect.gen(function* () {
		const root = yield* ArtifactRoot;
		const fs = yield* FileSystem.FileSystem;
		const store = yield* ExecutionFileStore;
		const bytes = new TextEncoder().encode('{"items":[]}');
		yield* store.retain("workflow-1", "workflow-1");
		yield* store.retain("workflow-1", "child-1");

		const first = yield* store.materializeOutputs("workflow-1", [bytes]);
		const second = yield* store.materializeOutputs("workflow-1", [bytes]);
		expect(first).toEqual(second);
		expect(first[0]).not.toContain(root);
		const [stored] = yield* store.resolveOutputs("workflow-1", first);
		if (stored === undefined) {
			throw new Error("Output handle did not resolve");
		}
		expect(yield* fs.readFileString(stored)).toBe('{"items":[]}');
		expect((yield* Effect.exit(store.resolveOutputs("workflow-2", first)))._tag).toBe("Failure");
		const restarted = yield* ExecutionFileStore.make;
		expect(yield* restarted.resolveOutputs("workflow-1", first)).toEqual([stored]);

		yield* store.release("workflow-1", "workflow-1");
		expect(yield* store.resolveOutputs("workflow-1", first)).toEqual([stored]);
		yield* store.release("workflow-1", "child-1");
		expect((yield* Effect.exit(store.resolveOutputs("workflow-1", first)))._tag).toBe("Failure");
	}),
);

harness.effect(
	"loads a stored input once, and again after its file is lost, until its owner releases it",
	() =>
		Effect.gen(function* () {
			const root = yield* ArtifactRoot;
			const path = yield* Path.Path;
			const fs = yield* FileSystem.FileSystem;
			const store = yield* ExecutionFileStore;
			let loads = 0;
			const input = store.materializeInput(
				"workflow-1",
				"checksum",
				Effect.sync(() => {
					loads++;
					return new TextEncoder().encode("records");
				}),
			);

			const [first] = yield* Effect.all([input, input], { concurrency: "unbounded" });
			expect(yield* fs.readFileString(first)).toBe("records");
			expect(loads).toBe(1);

			for (const entry of yield* fs.readDirectory(root)) {
				yield* fs.remove(path.join(root, entry), { recursive: true });
			}
			expect(yield* fs.readFileString(yield* input)).toBe("records");
			expect(loads).toBe(2);

			yield* store.retain("workflow-1", "child-1");
			yield* store.release("workflow-1", "child-1");
			expect(yield* fs.exists(first)).toBe(true);
			yield* store.release("workflow-1", "workflow-1");
			expect(yield* fs.exists(first)).toBe(false);
		}),
);
