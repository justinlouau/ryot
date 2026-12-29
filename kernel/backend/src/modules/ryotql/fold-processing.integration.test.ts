import { expect } from "bun:test";

import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import {
	aggregate,
	ascending,
	column,
	eq,
	field,
	join,
	literal,
	measure,
	rows,
	table,
} from "@ryot-io/ryotql";
import {
	eventProcessing,
	foldBacklogPredicate,
	foldedEvent,
	foldedEvents,
	foldStatusMeasures,
	projectionProcessing,
	projectionProcessingMeasures,
} from "@ryot-io/ryotql-recipes/projection-status";
import { withLayer } from "@ryot-io/testing/effect-test";
import { sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";
import { seedPluginRevision } from "#testing/plugin-revision";

import { unavailableComputedQueriesLayer } from "./computed.test-support";
import { executeQueryItems } from "./query.test-support";
import { RyotQLService } from "./service";

const reference = { kind: "local", pluginId: PluginId.make("folding") } as const;
const routing = {
	reference,
	folds: [
		{
			subject: { owner: { kind: "self" }, entitySchemaSlug: "item" },
			events: [{ owner: { kind: "self" }, eventSchemaSlug: "logged" }],
		},
	],
} as const;

const run = Effect.fn(function* (statement: ReturnType<typeof sql>) {
	const session = yield* DatabaseSession;
	return yield* session.run((db) => db.execute(statement));
});

type Measure = { readonly aggregation: Parameters<typeof measure>[1] };

const statusMeasures = (selected: { readonly failed: Measure; readonly pending: Measure }) =>
	[
		measure("failed", selected.failed.aggregation),
		measure("pending", selected.pending.aggregation),
	] as const;

const seed = Effect.gen(function* () {
	yield* run(
		sql`insert into "user" (id, name, email) values ('owner', 'Owner', 'owner@example.test')`,
	);
	yield* seedPluginRevision({
		userIds: ["owner"],
		pluginId: "folding",
		revisionId: "revision",
		packageId: PluginPackageId.make("test/folding"),
	});
	yield* run(sql`insert into plugin (id, status, package_id, activation_id)
		values ('elsewhere', 'inactive', 'test/elsewhere', 'elsewhere')`);
	yield* run(sql`insert into entity (id, name, user_id, entity_schema_slug, entity_schema_plugin_id)
		select id, id, 'owner', case when id = 'batch' then 'group' else 'item' end, 'folding'
		from unnest(array['a', 'b', 'c', 'd', 'part', 'batch']) id`);
	yield* run(sql`insert into event (id, user_id, entity_id, session_entity_id, event_schema_slug,
			event_schema_plugin_id, occurred_at, properties)
		values ('a-1', 'owner', 'a', 'batch', 'logged', 'folding', now(), '{}'),
			('part-1', 'owner', 'part', 'b', 'logged', 'folding', now(), '{}'),
			('c-1', 'owner', 'c', 'batch', 'logged', 'folding', now(), '{}'),
			('d-1', 'owner', 'd', null, 'logged', 'folding', now(), '{}')`);
	yield* run(sql`insert into derived_value
			(user_id, kind, target_id, subject_entity_id, plugin_id, value, status)
		values ('owner', 'subject', 'a', 'a', 'folding', '{}', 'ready'),
			('owner', 'subject', 'b', 'b', 'folding', '{}', 'pending'),
			('owner', 'subject', 'c', 'c', 'folding', '{}', 'failed'),
			('owner', 'subject', 'part', 'part', 'folding', '{}', 'failed'),
			('owner', 'subject', 'd', 'd', 'elsewhere', '{}', 'pending')`);
});

const databaseLayer = Layer.merge(
	RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	Layer.effectDiscard(seed),
).pipe(Layer.provideMerge(isolatedDatabaseLayer("ryotql_fold_processing")));

const subject = table("entity", "subject");
const event = table("event", "event");
const batch = table("entity", "batch");
const backlog = table("foldBacklog", "backlog");

const perSubject = rows(subject, {
	limit: 10,
	orderBy: [ascending(column(subject, "id"))],
	fields: [
		field("id", column(subject, "id")),
		field(
			"processing",
			projectionProcessing({
				routing,
				alias: "subjectBacklog",
				events: {
					from: event,
					where: eq(column(event, "entityId"), column(subject, "id")),
					joins: [join("inner", batch, eq(column(batch, "id"), column(event, "sessionEntityId")))],
				},
			}),
		),
	],
});

const allEvents = aggregate(backlog, {
	measures: statusMeasures(foldStatusMeasures(backlog)),
	where: foldBacklogPredicate(backlog, {
		reference,
		covers: foldedEvents(
			{ from: event, where: eq(column(event, "eventSchemaSlug"), literal("logged")) },
			routing,
		),
	}),
});

const perEvent = aggregate(event, {
	measures: statusMeasures(
		projectionProcessingMeasures({
			reference,
			alias: "eventBacklog",
			covers: foldedEvent(event, routing),
		}),
	),
});

const eventRows = rows(event, {
	limit: 10,
	orderBy: [ascending(column(event, "id"))],
	fields: [
		field("id", column(event, "id")),
		field("processing", eventProcessing(event, { routing, alias: "rowBacklog" })),
	],
});

withLayer(() => databaseLayer.pipe(Layer.provide(makeAppConfigLayer()))).effect(
	"reports a read's processing from the folds the kernel routes its events to",
	() =>
		Effect.gen(function* () {
			expect(yield* executeQueryItems(perSubject)).toEqual([
				{ id: "a", processing: "ready" },
				{ id: "b", processing: "ready" },
				{ id: "batch", processing: "ready" },
				{ id: "c", processing: "failed" },
				{ id: "d", processing: "ready" },
				{ id: "part", processing: "pending" },
			]);
			expect(yield* executeQueryItems(allEvents)).toEqual([{ failed: 1, pending: 1 }]);
			expect(yield* executeQueryItems(perEvent)).toEqual([{ failed: 1, pending: 1 }]);
			expect(yield* executeQueryItems(eventRows)).toEqual([
				{ id: "a-1", processing: "ready" },
				{ id: "c-1", processing: "failed" },
				{ id: "d-1", processing: "ready" },
				{ id: "part-1", processing: "pending" },
			]);

			yield* run(sql`insert into derived_rebuild (user_id, plugin_id, status)
					values ('owner', 'folding', 'pending')`);
			expect(yield* executeQueryItems(perSubject)).toEqual([
				{ id: "a", processing: "pending" },
				{ id: "b", processing: "ready" },
				{ id: "batch", processing: "ready" },
				{ id: "c", processing: "failed" },
				{ id: "d", processing: "ready" },
				{ id: "part", processing: "pending" },
			]);
			expect(yield* executeQueryItems(allEvents)).toEqual([{ failed: 1, pending: 2 }]);
			expect(yield* executeQueryItems(perEvent)).toEqual([{ failed: 1, pending: 4 }]);

			yield* run(sql`update derived_rebuild set status = 'failed'`);
			expect(yield* executeQueryItems(perEvent)).toEqual([{ failed: 4, pending: 1 }]);
		}),
);
