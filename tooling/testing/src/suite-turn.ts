import { Database, SQLiteError } from "bun:sqlite";

import { $ } from "bun";
import { Console, Effect, Schedule, Schema } from "effect";

const heldVariable = "RYOT_TEST_SUITE_TURN";

/** The environment of processes that run inside a turn their parent already took. */
export const suiteTurnHeld = { [heldVariable]: "held" };

class SuiteBusy extends Schema.TaggedError<SuiteBusy, { readonly brand: unique symbol }>()(
	"SuiteBusy",
	{},
) {}

// SQLite's file lock ends with its process, so a killed suite never blocks the next one.
const lock = (file: string, use: "alone" | "shared") =>
	Effect.suspend(() => {
		const database = new Database(file, { create: true });
		try {
			database.run("pragma busy_timeout = 0");
			database.run(use === "alone" ? "begin exclusive" : "begin");
			database.query("select count(*) from sqlite_master").get();
			return Effect.succeed(database);
		} catch (cause) {
			database.close();
			return cause instanceof SQLiteError && cause.code?.startsWith("SQLITE_BUSY")
				? Effect.fail(new SuiteBusy())
				: Effect.die(cause);
		}
	});

export const waitForSuiteTurn = (use: "alone" | "shared", directory: string) => {
	const take = lock(`${directory}/ryot-test-suites.sqlite`, use);
	return Effect.acquireRelease(
		take.pipe(
			Effect.tapError(() => Console.error("Waiting for another Ryot test suite to finish.")),
			Effect.catch(() => take.pipe(Effect.retry(Schedule.spaced("500 millis")))),
		),
		(database) => Effect.sync(() => database.close()),
		{ interruptible: true },
	);
};

/**
 * Waits until this suite can run without overloading the computer. Suites that start servers or
 * databases run `alone` across all worktrees; `shared` suites only wait for those.
 */
export const takeSuiteTurn = Effect.fn(function* (use: "alone" | "shared") {
	if (Bun.env["CI"] || Bun.env[heldVariable]) {
		return;
	}
	const directory = yield* Effect.promise(() =>
		$`git rev-parse --path-format=absolute --git-common-dir`.text(),
	);
	yield* waitForSuiteTurn(use, directory.trim());
});
