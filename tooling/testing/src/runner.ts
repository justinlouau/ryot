import { Config, Effect, Option, Schema } from "effect";

import { suiteTurnHeld } from "./suite-turn.js";
import { TestTimeout, testTimeout } from "./test-timeout.js";

class TestRunError extends Schema.TaggedError<TestRunError, { readonly brand: unique symbol }>()(
	"TestRunError",
	{ exitCode: Schema.Finite },
) {}

// A shard selects this run's files; nested runners started by those files run unsharded.
const { RYOT_TEST_SHARD: _shard, ...parentEnvironment } = process.env;

const TestWorkers = Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0));

const testShard = Effect.runSync(
	Config.option(
		Config.schema(Schema.String.check(Schema.isPattern(/^[1-9]\d*\/[1-9]\d*$/)), "RYOT_TEST_SHARD"),
	),
);

export const testWorkers = Effect.fn(function* (
	fallback: number,
	args: ReadonlyArray<string> = process.argv.slice(2),
) {
	const argument = args.findLast(
		(value) => value === "--parallel" || value.startsWith("--parallel="),
	);
	if (argument === undefined) {
		return fallback;
	}
	if (argument === "--parallel") {
		return navigator.hardwareConcurrency;
	}
	return yield* Schema.decodeEffect(TestWorkers)(argument.slice("--parallel=".length));
});

/** Runs a suite's command to its end inside the turn its caller took. */
export const runSuiteProcess = Effect.fn(function* (options: {
	readonly command: ReadonlyArray<string>;
	readonly env: Readonly<Record<string, string | undefined>>;
}) {
	const subprocess = yield* Effect.acquireRelease(
		Effect.sync(() =>
			Bun.spawn([...options.command], {
				stdin: "inherit",
				stdout: "inherit",
				stderr: "inherit",
				env: { ...options.env, ...suiteTurnHeld },
			}),
		),
		(child) =>
			Effect.gen(function* () {
				if (child.exitCode === null) {
					child.kill();
				}
				yield* Effect.promise(() => child.exited);
			}),
	);
	const code = yield* Effect.promise(() => subprocess.exited);
	if (code !== 0) {
		return yield* new TestRunError({ exitCode: code });
	}
	return undefined;
});

export const runTests = Effect.fn(function* (
	options: {
		timeout?: number;
		workers?: number | undefined;
		args?: ReadonlyArray<string>;
		env?: undefined | Readonly<Record<string, string>>;
	} = {},
) {
	const args = options.args ?? process.argv.slice(2);
	const timeoutIndex = args.findLastIndex(
		(argument) => argument === "--timeout" || argument.startsWith("--timeout="),
	);
	const timeoutArgument = args[timeoutIndex];
	const timeout =
		timeoutArgument === undefined
			? (options.timeout ?? testTimeout ?? 0)
			: yield* Schema.decodeUnknownEffect(TestTimeout)(
					timeoutArgument === "--timeout"
						? args[timeoutIndex + 1]
						: timeoutArgument.slice("--timeout=".length),
				);
	return yield* runSuiteProcess({
		env: { ...parentEnvironment, ...options.env, RYOT_TEST_TIMEOUT: String(timeout) },
		command: [
			process.execPath,
			"test",
			"--isolate",
			"--no-orphans",
			`--timeout=${timeout}`,
			...(options.workers === undefined ? [] : [`--parallel=${options.workers}`]),
			...(Option.isSome(testShard) ? [`--shard=${testShard.value}`] : []),
			...args,
		],
	});
});
