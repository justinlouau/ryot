import { expect } from "bun:test";

import { withLayer } from "@ryot-io/testing/effect-test";
import { objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { Effect } from "effect";

import { compilerPlatformLayer } from "../vite/platform";
import { bundleSandboxPackage } from "./bundle";
import { resolveSandboxCompilerDependencies } from "./dependencies";

withLayer(compilerPlatformLayer).effect("audits Bun references from emitted code", () =>
	Effect.gen(function* () {
		const dependencies = yield* resolveSandboxCompilerDependencies;
		const failure = yield* Effect.flip(
			bundleSandboxPackage(
				{ "entry.ts": "declare const Bun: { version: string }; export default Bun.version;" },
				[{ path: "entry.ts" }],
				dependencies.sdkEntries,
				1,
			),
		);
		expect(failure.diagnostics).toEqual<unknown>([
			objectContaining({
				code: "RYOT_BUNDLE",
				message: stringContaining("forbidden CommonJS, Bun, or browser helper"),
			}),
		]);
	}),
);
