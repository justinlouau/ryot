import { afterEach } from "bun:test";

import { Effect } from "effect";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { createTestRyotClock } from "./testing";

export const setupReactTests = () => {
	const roots: Root[] = [];
	const clocks: ReturnType<typeof createTestRyotClock>[] = [];

	const makeClock = (...args: Parameters<typeof createTestRyotClock>) => {
		const clock = createTestRyotClock(...args);
		clocks.push(clock);
		return clock;
	};

	const makeRoot = () => {
		const container = document.createElement("div");
		document.body.append(container);
		const root = createRoot(container);
		roots.push(root);
		return { root, container };
	};

	const unmountRoots = () => {
		for (const root of roots.splice(0)) {
			act(() => root.unmount());
		}
	};

	afterEach(() => {
		unmountRoots();
		return Effect.runPromise(
			Effect.andThen(
				Effect.forEach(clocks.splice(0), (clock) => Effect.promise(() => clock.dispose()), {
					discard: true,
					concurrency: "unbounded",
				}),
				Effect.sync(() => {
					document.body.innerHTML = "";
				}),
			),
		);
	});

	return { makeRoot, makeClock, unmountRoots };
};
