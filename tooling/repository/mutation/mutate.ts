import { BunRuntime, BunServices } from "@effect/platform-bun";
import { postgresTestSetup } from "@ryot-io/testing/postgres-container";
import { suiteTurnHeld, takeSuiteTurn } from "@ryot-io/testing/suite-turn";
import { $ } from "bun";
import { Clock, Console, Effect, FileSystem, Option, Path } from "effect";
import { ChildProcess } from "effect/process";

import { findMutations, type Mutation } from "./mutations";

const usage =
	"Usage: bun run mutate <source file> <test file>... [--since=<commit>] [--limit=<number>]";
const preload = Bun.fileURLToPath(new URL("./preload.ts", import.meta.url));

type TestGroup = {
	readonly cwd: string;
	readonly files: ReadonlyArray<string>;
	readonly script: "test" | "test:integration";
};

const option = (name: string) =>
	process.argv.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);

const packageDirectory = Effect.fn(function* (file: string) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	let directory = path.dirname(file);
	while (!(yield* fs.exists(path.join(directory, "package.json")))) {
		directory = path.dirname(directory);
	}
	return directory;
});

const groupTests = Effect.fn(function* (files: ReadonlyArray<string>) {
	const path = yield* Path.Path;
	const groups: Array<TestGroup> = [];
	for (const script of ["test", "test:integration"] as const) {
		const matching = files.filter(
			(file) => /\.integration\.test\.tsx?$/.test(file) === (script === "test:integration"),
		);
		const located = yield* Effect.forEach(matching, (file) =>
			packageDirectory(file).pipe(Effect.map((cwd) => ({ cwd, file: path.relative(cwd, file) }))),
		);
		for (const [cwd, members] of Map.groupBy(located, (member) => member.cwd)) {
			groups.push({ cwd, script, files: members.map(({ file }) => file) });
		}
	}
	return groups;
});

/** `undefined` when the whole file is new since the commit. */
const changedLines = Effect.fn(function* (file: string, since: string) {
	const path = yield* Path.Path;
	const cwd = path.dirname(file);
	const existed = yield* Effect.promise(() =>
		$`git cat-file -e ${`${since}:./${path.basename(file)}`}`.cwd(cwd).quiet().nothrow(),
	);
	if (existed.exitCode !== 0) {
		return undefined;
	}
	const diff = yield* Effect.promise(() => $`git diff -U0 ${since} -- ${file}`.cwd(cwd).text());
	return new Set(
		Array.from(diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)).flatMap(([, start, count]) =>
			Array.from({ length: Number(count ?? 1) }, (_, index) => Number(start) + index),
		),
	);
});

const program = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const [file, ...tests] = process.argv
		.slice(2)
		.filter((argument) => !argument.startsWith("--"))
		.map((argument) => path.resolve(argument));
	if (file === undefined || tests.length === 0) {
		return yield* Effect.die(usage);
	}

	const source = yield* fs.readFileString(file);
	const since = option("since");
	const lines = since === undefined ? undefined : yield* changedLines(file, since);
	const found = findMutations(file, source).filter(({ line }) => !lines || lines.has(line));
	const count = Math.min(found.length, Number(option("limit") ?? 40));
	const selected = found.filter(
		(_, index) =>
			Math.floor((index * count) / found.length) !==
			Math.floor(((index - 1) * count) / found.length),
	);

	const groups = yield* groupTests(tests);
	const integration = groups.some(({ script }) => script === "test:integration");
	yield* takeSuiteTurn(integration ? "alone" : "shared");
	const databaseUrl = integration
		? yield* postgresTestSetup({ label: "mutation", maxConnections: 1200 })
		: undefined;
	const passes = (group: TestGroup, mutation?: Pick<Mutation, "end" | "text" | "start">) =>
		ChildProcess.make(
			process.execPath,
			["run", group.script, "--bail", `--preload=${preload}`, ...group.files],
			{
				cwd: group.cwd,
				extendEnv: true,
				stdout: "ignore",
				stderr: "ignore",
				env: {
					...suiteTurnHeld,
					...(databaseUrl === undefined ? {} : { TEST_DATABASE_URL: databaseUrl }),
					...(mutation && {
						MUTATION_FILE: file,
						MUTATION_TEXT: mutation.text,
						MUTATION_END: String(mutation.end),
						MUTATION_START: String(mutation.start),
					}),
				},
			},
		).pipe(
			Effect.flatMap(({ exitCode }) => exitCode),
			Effect.map((exitCode) => exitCode === 0),
			Effect.scoped,
		);

	let remaining = selected;
	for (const group of groups) {
		const startedAt = yield* Clock.currentTimeMillis;
		if (!(yield* passes(group))) {
			return yield* Effect.die(`These tests fail without any break: ${group.files.join(", ")}`);
		}
		const limit = ((yield* Clock.currentTimeMillis) - startedAt) * 4 + 10_000;
		if (yield* passes(group, { end: 0, start: 0, text: "throw new Error();" })) {
			return yield* Effect.die(`These tests never load the file: ${group.files.join(", ")}`);
		}
		const survived = yield* Effect.filter(
			remaining,
			(mutation) =>
				passes(group, mutation).pipe(
					Effect.timeoutOption(limit),
					Effect.map(Option.getOrElse(() => false)),
				),
			{ concurrency: 3 },
		);
		remaining = survived;
	}

	const sourceLines = source.split("\n");
	yield* Console.log(
		`Made ${selected.length} of ${found.length} possible breaks. Tests noticed ${selected.length - remaining.length}.`,
	);
	yield* Effect.forEach(remaining, ({ line, summary }) =>
		Console.log(
			`${path.relative(".", file)}:${line}  ${summary}  ${sourceLines[line - 1]?.trim()}`,
		),
	);
	return undefined;
});

BunRuntime.runMain(Effect.scoped(program).pipe(Effect.provide(BunServices.layer)));
