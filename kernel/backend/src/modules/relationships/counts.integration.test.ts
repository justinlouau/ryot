import { expect } from "bun:test";

import { column, field, rows, table } from "@ryot-io/ryotql";
import { withLayer } from "@ryot-io/testing/effect-test";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { unavailableComputedQueriesLayer } from "#modules/ryotql/computed.test-support";
import { executeQueryItems } from "#modules/ryotql/query.test-support";
import { RyotQLService } from "#modules/ryotql/service";
import { relationshipCountStatements } from "#platform/db/relationship-counts";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { settleRelationshipCounts } from "./counts";

const link = (sourceEntityId: string, targetEntityId: string, userId: null | string = null) => ({
	userId,
	sourceEntityId,
	targetEntityId,
	relationshipSchemaSlug: "credit",
	id: `${sourceEntityId}-${targetEntityId}-${userId ?? "global"}`,
});

const run = (statement: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) => db.execute(sql.raw(statement), "objects")),
	);

const key =
	"source_entity_id || ':' || relationship_schema_slug || ':' || coalesce(user_id, 'global')";
const counted = run(
	`select ${key} as key, sum(count)::integer as total from relationship_count group by 1 having sum(count) <> 0 order by 1`,
);
const recounted = run(
	`select ${key} as key, count(*)::integer as total from relationship group by 1 order by 1`,
);
const expectCounts = Effect.fn(function* (total: number) {
	const expected = yield* recounted;
	expect(expected).toHaveLength(total);
	expect(yield* counted).toEqual(expected);
});

const settled = run(
	`select count(*)::integer as rows, bool_and(settled) as settled from relationship_count`,
);

const database = (name: string) =>
	Layer.merge(
		RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
		Layer.effectDiscard(
			Effect.flatMap(DatabaseSession, (session) =>
				session.run((db) =>
					Effect.gen(function* () {
						yield* db
							.insert(tables.user)
							.values(
								["owner", "other"].map((id) => ({ id, name: id, email: `${id}@test.local` })),
							);
						yield* db
							.insert(tables.entity)
							.values(
								["p1", "p2", "m1", "m2", "m3"].map((id) => ({
									id,
									name: id,
									userId: null,
									entitySchemaSlug: "root",
								})),
							);
						yield* db
							.insert(tables.relationship)
							.values([
								link("p1", "m1"),
								link("p1", "m2"),
								link("p1", "m3"),
								link("p2", "m1"),
								link("p2", "m2", "owner"),
								link("p2", "m3", "other"),
							]);
					}),
				),
			),
		),
	).pipe(Layer.provideMerge(isolatedDatabaseLayer(name)), Layer.provide(makeAppConfigLayer()));

withLayer(() => database("relationship_counts")).effect(
	"keeps counts equal to the relationships through every way they change",
	() =>
		Effect.gen(function* () {
			yield* expectCounts(4);
			yield* run(`update relationship set source_entity_id = 'p2' where id = 'p1-m3-global'`);
			yield* expectCounts(4);
			const before = yield* settled;
			yield* run(`update relationship set properties = '{"role":"lead"}'`);
			expect(yield* settled).toEqual(before);
			yield* run(`delete from entity where id = 'm1'`);
			yield* run(`delete from "user" where id = 'other'`);
			yield* expectCounts(3);
			yield* run(`delete from entity where id = 'p1'`);
			yield* expectCounts(2);

			yield* settleRelationshipCounts(100);
			yield* expectCounts(2);
			expect(yield* settled).toEqual([{ rows: 2, settled: true }]);
		}),
);

withLayer(() => database("relationship_count_batches")).effect(
	"settles in batches that leave every count as it was",
	() =>
		Effect.gen(function* () {
			yield* run(`insert into relationship (id, properties, source_entity_id, target_entity_id, relationship_schema_slug)
				values ('later', '{}', 'm1', 'm2', 'credit')`);
			yield* run(`delete from relationship where id = 'p1-m1-global'`);
			let more = true;
			while (more) {
				more = (yield* settleRelationshipCounts(1)).more;
				yield* expectCounts(5);
			}
			expect(yield* settled).toEqual([{ rows: 5, settled: true }]);
		}),
);

withLayer(() => database("relationship_count_first")).effect(
	"counts the relationships an earlier version stored once",
	() =>
		Effect.gen(function* () {
			yield* run(`truncate relationship_count`);
			yield* Effect.forEach(relationshipCountStatements, run);
			yield* expectCounts(4);
			yield* Effect.forEach(relationshipCountStatements, run);
			yield* expectCounts(4);
		}),
);

withLayer(() => database("relationship_count_reads")).effect(
	"reads global counts and the reader's own, never another user's",
	() =>
		Effect.gen(function* () {
			const counts = table("relationshipCount", "counts");
			const items = yield* executeQueryItems(
				rows(counts, {
					fields: [
						field("source", column(counts, "sourceEntityId")),
						field("count", column(counts, "count")),
					],
				}),
			);
			expect(
				sortBy(
					items.map((item) => `${String(item["source"])}:${String(item["count"])}`),
					(item) => item,
				),
			).toEqual(["p1:3", "p2:1", "p2:1"]);
		}),
);
