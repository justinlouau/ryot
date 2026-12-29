import { expect } from "bun:test";

import { BunFileSystem } from "@effect/platform-bun";
import { Effect, Exit, Fiber, FileSystem, Scope } from "effect";

import { withLayer } from "./effect-test.js";
import { waitForSuiteTurn } from "./suite-turn.js";

withLayer(BunFileSystem.layer).live("a suite that runs alone waits for every shared one", () =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-suite-turn-" });
		const take = Effect.fn(function* (use: "alone" | "shared") {
			const scope = yield* Scope.make();
			yield* waitForSuiteTurn(use, directory).pipe(Scope.provide(scope));
			return { end: Scope.close(scope, Exit.void) };
		});
		const first = yield* take("shared");
		const second = yield* take("shared");
		const alone = yield* Effect.forkChild(take("alone"), { startImmediately: true });
		yield* first.end;
		yield* Effect.sleep("700 millis");
		expect(alone.pollUnsafe()).toBeUndefined();
		yield* second.end;
		const running = yield* Fiber.join(alone);
		const next = yield* Effect.forkChild(take("shared"), { startImmediately: true });
		yield* Effect.sleep("700 millis");
		expect(next.pollUnsafe()).toBeUndefined();
		yield* running.end;
		yield* (yield* Fiber.join(next)).end;
	}),
);
