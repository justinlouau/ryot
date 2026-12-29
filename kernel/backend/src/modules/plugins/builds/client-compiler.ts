import { BunServices } from "@effect/platform-bun";
import { makeClientCompilerSupervisor } from "@ryot-io/plugin-build/client/supervisor";
import { PluginClientCompiler } from "@ryot-io/plugin-build/ports";
import { Effect, Layer } from "effect";

import { compilerWorkerPath } from "#platform/process/compiler-worker";

import { compilerBuildError } from "./backend-compiler";

export const PluginClientCompilerLive = Layer.effect(
	PluginClientCompiler,
	Effect.gen(function* () {
		const compiler = yield* makeClientCompilerSupervisor({
			workerPath: yield* compilerWorkerPath(
				"@ryot-io/plugin-build/client/worker",
				"plugin-client-compiler-worker.js",
			),
		});
		return PluginClientCompiler.of({
			compile: (input) =>
				compiler
					.compilePlugin({ ...input, kind: "plugin" })
					.pipe(Effect.mapError(compilerBuildError)),
		});
	}).pipe(Effect.orDie),
).pipe(Layer.provide(BunServices.layer));
