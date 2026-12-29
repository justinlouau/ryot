#!/usr/bin/env bun
import { BunRuntime } from "@effect/platform-bun";
import { Effect } from "effect";

import { runSuiteProcess } from "./runner.js";
import { takeSuiteTurn } from "./suite-turn.js";

BunRuntime.runMain(
	Effect.scoped(
		takeSuiteTurn("alone").pipe(
			Effect.andThen(runSuiteProcess({ env: process.env, command: process.argv.slice(2) })),
		),
	),
);
