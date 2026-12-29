import { BunRuntime } from "@effect/platform-bun";
import { Console, Effect } from "effect";

import { seedBenchmarkLibrary } from "./src/perf/library";
import { provideE2eServices } from "./src/support/e2e-runtime";

BunRuntime.runMain(
	provideE2eServices(seedBenchmarkLibrary).pipe(
		Effect.flatMap((account) => Console.log(JSON.stringify(account))),
	),
);
