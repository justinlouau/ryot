import { BunRuntime } from "@effect/platform-bun";
import { runTests } from "@ryot-io/testing/runner";
import { takeSuiteTurn } from "@ryot-io/testing/suite-turn";
import { Effect } from "effect";

const args = process.argv.slice(2);
const selected = args.some((arg) => arg.endsWith(".test.ts"));
BunRuntime.runMain(
	Effect.scoped(
		takeSuiteTurn("alone").pipe(
			Effect.andThen(
				runTests({ timeout: 150_000, args: selected ? args : ["tests/e2e", ...args] }),
			),
		),
	),
);
