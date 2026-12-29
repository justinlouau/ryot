import type { PluginRelationshipRetention } from "@ryot-io/contract/modules/plugins/manifest/entity-schemas";
import type {
	AppPropertyDefinition,
	PropertySchema,
} from "@ryot-io/contract/schema/property-schema";
import { and, asc, eq, inArray, isNotNull, lte, type SQL, sql } from "drizzle-orm";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

export const renewedInterest = sql`greatest(${tables.entity.interestUntil}, now() + interval '7 days')`;

export type DueEntity = { readonly id: string; readonly checkAfter: Date };

type ReferenceShape =
	| { readonly kind: "id" }
	| { readonly kind: "array"; readonly item: ReferenceShape }
	| { readonly key: string; readonly kind: "object"; readonly value: ReferenceShape };

const propertyReferenceShapes = (definition: AppPropertyDefinition): ReferenceShape[] => {
	if (definition.type === "string") {
		return definition.reference?.kind === "entity-id" ? [{ kind: "id" }] : [];
	}
	if (definition.type === "object") {
		return fieldReferenceShapes(definition.properties);
	}
	if (definition.type === "array") {
		return propertyReferenceShapes(definition.items).map((item) => ({ item, kind: "array" }));
	}
	return [];
};

const fieldReferenceShapes = (fields: PropertySchema["fields"]): ReferenceShape[] =>
	Object.entries(fields).flatMap(([key, definition]) =>
		propertyReferenceShapes(definition).map((value) => ({ key, value, kind: "object" as const })),
	);

const containing = (shape: ReferenceShape, id: SQL): SQL => {
	if (shape.kind === "id") {
		return sql`to_jsonb(${id})`;
	}
	if (shape.kind === "array") {
		return sql`jsonb_build_array(${containing(shape.item, id)})`;
	}
	return sql`jsonb_build_object(${shape.key}::text, ${containing(shape.value, id)})`;
};

const idList = (ids: ReadonlyArray<string>) =>
	sql`array(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`;

const schemaIn = (
	relationship: SQL,
	schemas: ReadonlyArray<{ readonly slug: string; readonly pluginId: string }>,
) =>
	schemas.length === 0
		? sql`false`
		: sql`(${relationship}.relationship_schema_plugin_id, ${relationship}.relationship_schema_slug) in (${sql.join(
				schemas.map(({ slug, pluginId }) => sql`(${pluginId}, ${slug})`),
				sql`, `,
			)})`;

type RetentionCatalog = {
	readonly root: ReadonlyArray<{ readonly slug: string; readonly pluginId: string }>;
	readonly composition: ReadonlyArray<{ readonly slug: string; readonly pluginId: string }>;
	readonly referenceShapes: Readonly<
		Record<"event" | "entity" | "relationship", ReadonlyArray<ReferenceShape>>
	>;
};

export const makeEntityRetentionRepository = Effect.gen(function* () {
	const session = yield* DatabaseSession;

	const retain = Effect.fn("EntityRetentionRepository.retain")(function* (
		ids: ReadonlyArray<string>,
	) {
		if (ids.length === 0) {
			return;
		}
		yield* session.run((db) =>
			db
				.update(tables.entity)
				.set({ interestUntil: renewedInterest })
				.where(
					and(sql`${tables.entity.id} = any(${idList(ids)})`, isNotNull(tables.entity.providerId)),
				),
		);
	});

	/** Schedules each unit's next look as one, so its members never come due apart. */
	const defer = Effect.fn("EntityRetentionRepository.defer")(function* (
		units: ReadonlyArray<ReadonlyArray<string>>,
	) {
		if (units.length === 0) {
			return;
		}
		yield* session.run((db) =>
			db.execute(sql`
				with unit as materialized (
					select members, now() + interval '14 days' + random() * interval '7 days' as check_after
					from jsonb_array_elements(${JSON.stringify(units)}::jsonb) members
				)
				update ${tables.entity} set check_after = unit.check_after
				from unit cross join lateral jsonb_array_elements_text(unit.members) member(id)
				where ${tables.entity.id} = member.id and ${tables.entity.providerId} is not null
			`),
		);
	});

	const hasActiveBackup = Effect.fn("EntityRetentionRepository.hasActiveBackup")(function* () {
		const rows = yield* session.run((db) =>
			db
				.select({ id: tables.backupRun.id })
				.from(tables.backupRun)
				.where(inArray(tables.backupRun.status, ["pending", "running"]))
				.limit(1),
		);
		return rows.length > 0;
	});

	const loadCatalog = Effect.fn("EntityRetentionRepository.loadCatalog")(function* () {
		const declared = yield* session.run((db) =>
			db
				.select({
					pluginId: tables.plugin.id,
					slug: tables.definitionRelationshipSchema.slug,
					retention: tables.definitionRelationshipSchema.retention,
				})
				.from(tables.plugin)
				.innerJoin(
					tables.definitionRelationshipSchema,
					eq(tables.definitionRelationshipSchema.pluginRevisionId, tables.plugin.activeRevisionId),
				)
				.where(isNotNull(tables.definitionRelationshipSchema.retention)),
		);
		const schemas = yield* session.run((db) =>
			db.execute<{
				propertiesSchema: PropertySchema;
				kind: keyof RetentionCatalog["referenceShapes"];
			}>(
				sql`select 'entity' as kind, properties_schema as "propertiesSchema" from ${tables.definitionEntitySchema}
					union select 'event', properties_schema from ${tables.definitionEventSchema}
					union select 'relationship', properties_schema from ${tables.definitionRelationshipSchema}`,
				"objects",
			),
		);
		const shapesOf = (kind: keyof RetentionCatalog["referenceShapes"]) => [
			...new Map(
				schemas
					.filter((schema) => schema.kind === kind)
					.flatMap(({ propertiesSchema }) => fieldReferenceShapes(propertiesSchema.fields))
					.map((shape) => [JSON.stringify(shape), shape]),
			).values(),
		];
		const withRetention = (retention: PluginRelationshipRetention) =>
			declared.flatMap((row) =>
				row.retention === retention ? [{ slug: row.slug, pluginId: row.pluginId }] : [],
			);
		return {
			root: withRetention("root"),
			composition: withRetention("composition"),
			referenceShapes: {
				event: shapesOf("event"),
				entity: shapesOf("entity"),
				relationship: shapesOf("relationship"),
			},
		} satisfies RetentionCatalog;
	});

	const listDue = Effect.fn("EntityRetentionRepository.listDue")(function* (input: {
		readonly limit: number;
		readonly after: null | DueEntity;
	}) {
		return yield* session.run((db) =>
			db
				.select({ id: tables.entity.id, checkAfter: tables.entity.checkAfter })
				.from(tables.entity)
				.where(
					and(
						isNotNull(tables.entity.providerId),
						lte(tables.entity.checkAfter, sql`now()`),
						input.after === null
							? undefined
							: sql`(${tables.entity.checkAfter}, ${tables.entity.id}) > (${input.after.checkAfter.toISOString()}::timestamptz, ${input.after.id})`,
					),
				)
				.orderBy(asc(tables.entity.checkAfter), asc(tables.entity.id))
				.limit(input.limit),
		);
	});

	/** The entities that belong to a composition unit with others. */
	const composedIds = Effect.fn("EntityRetentionRepository.composedIds")(function* (
		catalog: RetentionCatalog,
		ids: ReadonlyArray<string>,
	) {
		const candidates = idList(ids);
		const composition = schemaIn(sql`r`, catalog.composition);
		const rows = yield* session.run((db) =>
			db.execute<{ id: string }>(
				sql`select r.source_entity_id as id from ${tables.relationship} r
					where r.source_entity_id = any(${candidates}) and ${composition}
					union
					select r.target_entity_id from ${tables.relationship} r
					where r.target_entity_id = any(${candidates}) and ${composition}`,
				"objects",
			),
		);
		return new Set(rows.map(({ id }) => id));
	});

	const compositionUnit = Effect.fn("EntityRetentionRepository.compositionUnit")(function* (
		catalog: RetentionCatalog,
		member: string,
	) {
		const rows = yield* session.run((db) =>
			db.execute<{ id: string }>(
				sql`with recursive unit(id) as (
					select ${member}::text
					union
					select case when r.source_entity_id = unit.id then r.target_entity_id else r.source_entity_id end
					from unit
					join ${tables.relationship} r on r.source_entity_id = unit.id or r.target_entity_id = unit.id
					where ${schemaIn(sql`r`, catalog.composition)}
				)
				select id from unit`,
				"objects",
			),
		);
		return rows.map(({ id }) => id);
	});

	const lockMembers = Effect.fn("EntityRetentionRepository.lockMembers")(function* (
		ids: ReadonlyArray<string>,
	) {
		yield* session.requireTransaction;
		const rows = yield* session.run((db) =>
			db
				.select({ id: tables.entity.id })
				.from(tables.entity)
				.where(sql`${tables.entity.id} = any(${idList(ids)})`)
				.orderBy(sql`${tables.entity.id} collate "C"`)
				.for("update", { skipLocked: true }),
		);
		return new Set(rows.map(({ id }) => id));
	});

	/**
	 * Each condition is its own arm of a union. Joined with `or`, Postgres can use no index for them
	 * and reads whole tables for every candidate.
	 */
	const matching = Effect.fnUntraced(function* (
		ids: ReadonlyArray<string>,
		conditions: ReadonlyArray<SQL>,
	) {
		if (ids.length === 0 || conditions.length === 0) {
			return new Set<string>();
		}
		const arms = conditions.map(
			(condition) => sql`select entity.id from candidate
				join ${tables.entity} entity on entity.id = candidate.id where ${condition}`,
		);
		const rows = yield* session.run((db) =>
			db.execute<{ id: string }>(
				sql`with candidate as materialized (select id from unnest(${idList(ids)}) id)
					${sql.join(arms, sql` union `)}`,
				"objects",
			),
		);
		return new Set(rows.map((row) => row.id));
	});

	const id = sql`entity.id`;

	/** Those kept by their own row or by rows that name them in a column. */
	const directlyLiveIds = (catalog: RetentionCatalog, ids: ReadonlyArray<string>) =>
		matching(ids, [
			sql`entity.provider_id is null or entity.interest_until > now()`,
			sql`exists (select 1 from ${tables.event} e where e.entity_id = ${id})`,
			sql`exists (select 1 from ${tables.event} e where e.session_entity_id = ${id})`,
			...[sql`r.entity_id`, sql`r.parent_entity_id`].map(
				(column) =>
					sql`exists (select 1 from ${tables.reminder} r where r.removed_at is null and r.state in ('needs-scheduling', 'scheduled', 'processing') and ${column} = ${id})`,
			),
			...[sql`r.source_entity_id`, sql`r.target_entity_id`].flatMap((column) => [
				sql`exists (select 1 from ${tables.relationship} r where ${column} = ${id} and r.user_id is not null)`,
				sql`exists (select 1 from ${tables.relationship} r where ${column} = ${id} and ${schemaIn(sql`r`, catalog.root)})`,
			]),
			sql`exists (select 1 from ${tables.entityEnrichmentRequest} q where q.entity_id = ${id} and q.state in ('queued', 'running', 'retrying'))`,
			sql`exists (select 1 from ${tables.job} a where a.kind = 'entity-import' and a.status <> 'failed' and a.payload->>'providerId' = entity.provider_id and a.payload->>'externalId' = entity.external_id and a.payload->>'entitySchemaSlug' = entity.entity_schema_slug)`,
		]);

	/** Those kept by properties of user data or by the payload of an automation yet to run. */
	const referencedIds = (catalog: RetentionCatalog, ids: ReadonlyArray<string>) =>
		matching(ids, [
			...catalog.referenceShapes.event.map(
				(shape) =>
					sql`exists (select 1 from ${tables.event} e where e.properties @> ${containing(shape, id)})`,
			),
			...catalog.referenceShapes.relationship.map(
				(shape) =>
					sql`exists (select 1 from ${tables.relationship} r where r.properties @> ${containing(shape, id)})`,
			),
			...catalog.referenceShapes.entity.map(
				(shape) =>
					sql`exists (select 1 from ${tables.entity} referrer where referrer.provider_id is null and referrer.properties @> ${containing(shape, id)})`,
			),
			sql`${id} in (
				select value #>> '{}' from ${tables.scriptRun} run
				join ${tables.automationTrigger} t on t.id = run.trigger_id
				cross join lateral jsonb_path_query(t.payload, 'strict $.** ? (@.type() == "string")') value
				where run.status in ('queued', 'running')
			)`,
		]);

	/** The units with a live member. Property references are only looked up for units nothing else keeps. */
	const liveUnits = Effect.fn("EntityRetentionRepository.liveUnits")(function* (
		catalog: RetentionCatalog,
		units: ReadonlyArray<ReadonlyArray<string>>,
	) {
		const direct = yield* directlyLiveIds(catalog, units.flat());
		const rest = units.filter((members) => !members.some((member) => direct.has(member)));
		const referenced = yield* referencedIds(catalog, rest.flat());
		return new Set(
			units.filter((members) =>
				members.some((member) => direct.has(member) || referenced.has(member)),
			),
		);
	});

	const referenceNeighbors = Effect.fn("EntityRetentionRepository.referenceNeighbors")(function* (
		catalog: RetentionCatalog,
		ids: ReadonlyArray<string>,
	) {
		if (ids.length === 0) {
			return [];
		}
		const members = idList(ids);
		const reference = sql`r.source_entity_id <> r.target_entity_id
				and r.user_id is null
				and not ${schemaIn(sql`r`, catalog.composition)}
				and not ${schemaIn(sql`r`, catalog.root)}`;
		return yield* session.run((db) =>
			db.execute<{ memberId: string; neighborId: string }>(
				sql`select r.source_entity_id as "memberId", r.target_entity_id as "neighborId"
					from ${tables.relationship} r
					where r.source_entity_id = any(${members}) and ${reference}
					union
					select r.target_entity_id, r.source_entity_id
					from ${tables.relationship} r
					where r.target_entity_id = any(${members}) and ${reference}`,
				"objects",
			),
		);
	});

	const collect = Effect.fn("EntityRetentionRepository.collect")(function* (input: {
		readonly ids: ReadonlyArray<string>;
		readonly survivingNeighbors: ReadonlyArray<string>;
	}) {
		if (input.ids.length === 0) {
			return 0;
		}
		if (input.survivingNeighbors.length > 0) {
			yield* session.run((db) =>
				db
					.update(tables.entity)
					.set({ relatedPopulatedAt: null })
					.where(
						and(
							sql`${tables.entity.id} = any(${idList(input.survivingNeighbors)})`,
							isNotNull(tables.entity.relatedPopulatedAt),
						),
					),
			);
		}
		const rows = yield* session.run((db) =>
			db
				.delete(tables.entity)
				.where(sql`${tables.entity.id} = any(${idList(input.ids)})`)
				.returning({ id: tables.entity.id }),
		);
		return rows.length;
	});

	return {
		defer,
		retain,
		collect,
		listDue,
		liveUnits,
		composedIds,
		loadCatalog,
		lockMembers,
		compositionUnit,
		hasActiveBackup,
		referenceNeighbors,
	};
});
