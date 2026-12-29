import { Effect, Ref } from "effect";

import { drainBatches } from "#modules/scheduler/service";
import type { CronTask } from "#modules/scheduler/types";

import { makeEntityGraphCollector } from "./collector";
import type { DueEntity } from "./repository";

export const entityGraphFrequentTask: CronTask<
	never,
	Effect.Services<ReturnType<typeof makeEntityGraphCollector>>
> = {
	name: "entity-graph-collection",
	run: () =>
		Effect.gen(function* () {
			const collector = yield* makeEntityGraphCollector();
			const cursor = yield* Ref.make<null | DueEntity>(null);
			yield* drainBatches(
				Effect.gen(function* () {
					const { next } = yield* collector.runBatch({ limit: 500, after: yield* Ref.get(cursor) });
					yield* Ref.set(cursor, next);
					return { more: next !== null };
				}),
			);
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.logWarning("entity graph collection batch failed", cause),
			),
		),
};
