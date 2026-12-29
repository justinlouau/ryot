import { sql } from "drizzle-orm";
import { Effect, Schema } from "effect";

import { drainBatches } from "#modules/scheduler/service";
import type { CronTask } from "#modules/scheduler/types";
import { relationshipCountKey } from "#platform/db/relationship-counts";
import { DatabaseSession } from "#platform/db/session";

const decodePending = Schema.decodeUnknownEffect(
	Schema.Tuple([Schema.Struct({ pending: Schema.Int })]),
);

/** Replaces the changes to each entity's counts with their sums. Counts read the same throughout. */
export const settleRelationshipCounts = Effect.fn("settleRelationshipCounts")(function* (
	limit: number,
) {
	const session = yield* DatabaseSession;
	const key = sql.raw(relationshipCountKey);
	const rows = yield* session.run((db) =>
		db.execute(
			sql`with pending as (
				select ${key} from relationship_count where not settled order by id limit ${limit}
			), removed as (
				delete from relationship_count total using (select distinct * from pending) changed
				where total.source_entity_id = changed.source_entity_id
					and total.relationship_schema_slug = changed.relationship_schema_slug
					and total.relationship_schema_plugin_id is not distinct from changed.relationship_schema_plugin_id
					and total.user_id is not distinct from changed.user_id
				returning total.*
			), sums as (
				insert into relationship_count (${key}, count, settled)
				select ${key}, sum(count), true from removed group by ${key} having sum(count) <> 0
			)
			select count(*)::integer as pending from pending`,
			"objects",
		),
	);
	const [{ pending }] = yield* Effect.orDie(decodePending(rows));
	return { more: pending === limit };
});

export const relationshipCountFrequentTask: CronTask<never, DatabaseSession> = {
	name: "relationship-count-settlement",
	run: () =>
		drainBatches(settleRelationshipCounts(5_000)).pipe(
			Effect.catchCause((cause) =>
				Effect.logWarning("Relationship counts could not be settled", cause),
			),
		),
};
