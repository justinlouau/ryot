import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem } from "effect";

import { currentCheckout } from "./checkout";
import { connectDatabase, dropWorktreeData, startServices, worktreeDatabases } from "./services";

const program = Effect.gen(function* () {
	const command = process.argv[2];
	const checkout = yield* currentCheckout;
	if (command !== "clean" && command !== "reset") {
		return yield* Effect.die("Expected clean or reset");
	}
	if (command === "reset" && checkout.isMain) {
		return yield* Effect.die("dev:reset removes a worktree's data. Run it from a worktree.");
	}
	const fs = yield* FileSystem.FileSystem;
	yield* startServices;
	const sql = yield* connectDatabase;
	const removed = yield* Effect.filter(yield* worktreeDatabases(sql), ({ name, root }) =>
		command === "reset"
			? Effect.succeed(name === checkout.database)
			: fs.exists(root).pipe(Effect.map((exists) => !exists)),
	);
	yield* Effect.forEach(removed, ({ name, root }) =>
		dropWorktreeData(sql, name).pipe(Effect.andThen(Console.log(`Removed the data of ${root}.`))),
	);
	if (removed.length === 0) {
		yield* Console.log("There is no worktree data to remove.");
	}
	return undefined;
});

BunRuntime.runMain(Effect.scoped(program).pipe(Effect.provide(BunServices.layer)));
