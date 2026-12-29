import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import {
	EntityId,
	EntitySchemaSlug,
	EventId,
	EventSchemaSlug,
	type PluginId,
} from "@ryot-io/contract/schema/brands";
import {
	and,
	column,
	defineRecipe,
	eq,
	literal,
	selectedAggregate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { IsoDateString } from "@ryot-io/ryotql-recipes/codecs";
import { eventOrderDescending } from "@ryot-io/ryotql-recipes/events";
import {
	foldStatusMeasures,
	projectionProcessingState,
} from "@ryot-io/ryotql-recipes/projection-status";
import { Effect, Result, Schema } from "effect";

import { manifestText } from "~/fixtures/kernel/manifest-text";
import { expect } from "~/support/effect-test";

import type { Client } from "./auth";
import { createEntity } from "./entities";
import { pollUntil } from "./polling";
import { executeRyotQLRecipe, PropertyRecord } from "./ryotql";
import { testPluginEntitySchema } from "./test-plugin";

const eventProjectionsRecipe = (() => {
	const backlog = table("foldBacklog", "settledBacklog");
	return defineRecipe({
		map: ({ processing }) => Result.succeed(projectionProcessingState(processing)),
		queries: { processing: selectedAggregate(backlog, { measures: foldStatusMeasures(backlog) }) },
	});
})();

export const waitForEventProjections = (client: Client) =>
	pollUntil(
		"event projections settled",
		executeRyotQLRecipe(client, eventProjectionsRecipe, {}).pipe(
			Effect.map((state) => (state === "pending" ? null : state)),
		),
	).pipe(Effect.tap((state) => Effect.sync(() => expect(state).toBe("ready"))));

export const ratedItemEntitySchema = {
	...testPluginEntitySchema({ slug: "item", name: "Rated item" }),
	eventSchemas: [
		{
			slug: "finished",
			name: manifestText("Finished"),
			propertiesSchema: {
				fields: {
					rating: { description: "Rating", type: "number" as const, label: manifestText("Rating") },
				},
			},
		},
	],
};

export const createRatedItem = (client: Client, pluginId: PluginId) =>
	Effect.map(
		createEntity(client, {
			properties: {},
			name: "Rated item",
			entitySchema: {
				owner: definitionOwner(pluginId),
				slug: EntitySchemaSlug.make(ratedItemEntitySchema.slug),
			},
		}),
		(entity) => ({
			entityId: entity.id,
			entitySchemaSlug: ratedItemEntitySchema.slug,
			eventSchemaSlug: EventSchemaSlug.make("finished"),
		}),
	);

const entityEventsRecipe = (entityId: string, eventSchemaSlug: string | undefined) => {
	const event = table("event", "event");
	return defineRecipe({
		map: ({ events }) => Result.succeed(events.items),
		queries: {
			events: selectedRows(event, {
				orderBy: eventOrderDescending(event),
				where: and(
					eq(column(event, "entityId"), literal(entityId)),
					...(eventSchemaSlug
						? [eq(column(event, "eventSchemaSlug"), literal(eventSchemaSlug))]
						: []),
				),
				selection: {
					id: selectedField(column(event, "id"), EventId),
					occurredAt: selectedField(column(event, "occurredAt"), IsoDateString),
					properties: selectedField(column(event, "properties"), PropertyRecord),
					eventSchemaSlug: selectedField(column(event, "eventSchemaSlug"), EventSchemaSlug),
					sessionEntityId: selectedField(column(event, "sessionEntityId"), Schema.NullOr(EntityId)),
				},
			}),
		},
	});
};

export const listEventsForEntity = (
	client: Client,
	entityId: string,
	after: string | undefined,
	limit: number,
	options: { eventSchemaSlug?: string } = {},
) =>
	executeRyotQLRecipe(
		client,
		entityEventsRecipe(entityId, options.eventSchemaSlug),
		{},
		{ pages: { events: { after, limit } } },
	);

export const waitForEventWithSchema = (client: Client, entityId: string, eventSchemaSlug: string) =>
	pollUntil(
		`${eventSchemaSlug} event on entity ${entityId}`,
		Effect.gen(function* () {
			const events = yield* listEventsForEntity(client, entityId, undefined, 100);
			return events.find((event) => event.eventSchemaSlug === eventSchemaSlug) ?? null;
		}),
	);

export const listEventSlugs = (client: Client, entityId: string) =>
	Effect.gen(function* () {
		const events = yield* listEventsForEntity(client, entityId, undefined, 100);
		return events.map((event) => event.eventSchemaSlug);
	});

export const waitForEventSlugs = (client: Client, entityId: string, requiredSlug: string) =>
	pollUntil(
		`'${requiredSlug}' event on entity ${entityId}`,
		Effect.gen(function* () {
			const slugs = yield* listEventSlugs(client, entityId);
			return slugs.some((slug) => slug === requiredSlug) ? slugs : null;
		}),
	);
