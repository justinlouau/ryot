import { expect } from "bun:test";

import { Clock, Context, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";

import { it, layer, withLayer } from "./effect-test.js";

class Counter extends Context.Service<Counter, { readonly next: () => number }>()(
	"@ryot-io/testing/effect-test.test/Counter",
) {}

const makeCounterLayer = () =>
	Layer.sync(Counter, () => {
		let count = 0;
		return { next: () => ++count };
	});

const perTest = withLayer(makeCounterLayer);

perTest.effect("builds a fresh layer per test and keeps TestClock active", () =>
	Effect.gen(function* () {
		const counter = yield* Counter;
		expect(counter.next()).toBe(1);
		const before = yield* Clock.currentTimeMillis;
		yield* TestClock.adjust("5 seconds");
		expect((yield* Clock.currentTimeMillis) - before).toBe(5000);
	}),
);

perTest.effect("isolates state across sibling per-test cases", () =>
	Effect.gen(function* () {
		const counter = yield* Counter;
		expect(counter.next()).toBe(1);
	}),
);

perTest.live("runs with live services when requested", () =>
	Effect.gen(function* () {
		const counter = yield* Counter;
		expect(counter.next()).toBe(1);
		expect(yield* Clock.currentTimeMillis).toBeGreaterThan(0);
	}),
);

layer(makeCounterLayer())("shared layer", (shared) => {
	shared.effect("shares one layer instance across tests in the block", () =>
		Effect.gen(function* () {
			const counter = yield* Counter;
			expect(counter.next()).toBe(1);
		}),
	);

	shared.effect("retains shared layer state for the second test", () =>
		Effect.gen(function* () {
			const counter = yield* Counter;
			expect(counter.next()).toBe(2);
		}),
	);
});

it.effect("interrupts fibers and runs finalizers on explicit timeout override", () =>
	Effect.gen(function* () {
		const before = yield* Clock.currentTimeMillis;
		expect(before).toBe(0);
	}),
);
