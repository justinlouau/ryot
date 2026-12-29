import { afterAll, beforeAll, describe, expect } from "bun:test";

import { assert } from "@ryot-io/testing/assert";
import { it as fullIt, type TestContext } from "@ryot-io/testing/effect-test";
import { Effect, type Scope } from "effect";

import { type E2eServices, provideE2eServices, TestName } from "./e2e-runtime";

export { assert, expect, afterAll, describe, beforeAll };
export { runPromise } from "./e2e-runtime";

export const it = Object.assign(
	(name: string, test: () => void, timeout?: number) => fullIt(name, test, timeout),
	{
		live: <A, E>(
			name: string,
			self: (context: TestContext) => Effect.Effect<A, E, Scope.Scope | E2eServices>,
			timeout?: number,
		) =>
			fullIt.live(
				name,
				(context) => provideE2eServices(Effect.provideService(self(context), TestName, name)),
				timeout,
			),
	},
);
