import type { ContractPayload, ContractSuccess } from "@ryot-io/contract/client";
import { EnrichmentState } from "@ryot-io/contract/modules/entities/schemas";
import type { PopulationSeedLevel } from "@ryot-io/contract/modules/test-support/contract";
import {
	EntityId,
	EntitySchemaSlug,
	PluginId,
	SandboxProviderId,
} from "@ryot-io/contract/schema/brands";
import {
	and,
	column,
	defineRecipe,
	eq,
	isNull,
	literal,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { IsoDateString } from "@ryot-io/ryotql-recipes/codecs";
import { DateTime, Effect, Result, Schema } from "effect";

import { requireObjectRecord, requirePresent } from "~/support/assertions";
import type { HarnessTarget } from "~/support/harness-target";

import type { Client } from "./auth";
import { getApiClient } from "./contract-client";
import { createPluginSchema } from "./entity-schemas";
import { pollUntil } from "./polling";
import { executeRyotQLRecipe, PropertyRecord } from "./ryotql";

type CreateEntityInput = ContractPayload<"entities", "create">;
type EntitySchemaReference = CreateEntityInput["entitySchema"];
type CreateEntityResult = ContractSuccess<"entities", "create">;

function withRecordProperties(
	entity: CreateEntityResult["entity"],
): { properties: Record<string, unknown> } & Omit<CreateEntityResult["entity"], "properties"> {
	return {
		...entity,
		properties: requireObjectRecord(entity.properties, "Entity properties must be an object"),
	};
}

export const createEntity = (client: Client, body: CreateEntityInput) =>
	Effect.gen(function* () {
		const result = yield* client.call((c) => c.entities.create({ payload: body }));

		requirePresent(result.entity.id, "Failed to create entity");

		return withRecordProperties(result.entity);
	});

const entityTable = table("entity", "entity");

const entityRecipe = (entityId: string) =>
	defineRecipe({
		map: ({ row }) => Result.succeed(row),
		queries: {
			row: selectedOptionalRow(entityTable, {
				where: eq(column(entityTable, "id"), literal(entityId)),
				selection: {
					id: selectedField(column(entityTable, "id"), EntityId),
					name: selectedField(column(entityTable, "name"), Schema.String),
					createdAt: selectedField(column(entityTable, "createdAt"), IsoDateString),
					updatedAt: selectedField(column(entityTable, "updatedAt"), IsoDateString),
					properties: selectedField(column(entityTable, "properties"), PropertyRecord),
					populationStatus: selectedField(column(entityTable, "populationStatus"), EnrichmentState),
					externalId: selectedField(
						column(entityTable, "externalId"),
						Schema.NullOr(Schema.String),
					),
					entitySchemaSlug: selectedField(
						column(entityTable, "entitySchemaSlug"),
						EntitySchemaSlug,
					),
					translationStatus: selectedField(
						column(entityTable, "translationStatus"),
						EnrichmentState,
					),
					populatedAt: selectedField(
						column(entityTable, "populatedAt"),
						Schema.NullOr(IsoDateString),
					),
					providerId: selectedField(
						column(entityTable, "providerId"),
						Schema.NullOr(SandboxProviderId),
					),
					relatedPopulationStatus: selectedField(
						column(entityTable, "relatedPopulationStatus"),
						EnrichmentState,
					),
					providerCheckedAt: selectedField(
						column(entityTable, "providerCheckedAt"),
						Schema.NullOr(IsoDateString),
					),
					entitySchemaPluginId: selectedField(
						column(entityTable, "entitySchemaPluginId"),
						Schema.NullOr(PluginId),
					),
				},
			}),
		},
	});

export const getEntity = (client: Client, entityId: string) =>
	executeRyotQLRecipe(client, entityRecipe(entityId), {}).pipe(
		Effect.map((row) => requirePresent(row, `Entity '${entityId}' not found`)),
	);

const entityByNameRecipe = (input: {
	readonly name: string;
	readonly entitySchema: EntitySchemaReference;
}) => {
	const { slug, owner } = input.entitySchema;
	return defineRecipe({
		map: ({ row }) => Result.succeed(row?.id),
		queries: {
			row: selectedOptionalRow(entityTable, {
				selection: { id: selectedField(column(entityTable, "id"), EntityId) },
				where: and(
					eq(column(entityTable, "name"), literal(input.name)),
					eq(column(entityTable, "entitySchemaSlug"), literal(slug)),
					owner.kind === "plugin"
						? eq(column(entityTable, "entitySchemaPluginId"), literal(owner.pluginId))
						: isNull(column(entityTable, "entitySchemaPluginId")),
				),
			}),
		},
	});
};

/** The name must be unique in its schema. */
export const findEntityIdByName = (
	client: Client,
	input: Parameters<typeof entityByNameRecipe>[0],
) =>
	executeRyotQLRecipe(client, entityByNameRecipe(input), {}).pipe(
		Effect.map((id) => requirePresent(id, `Entity '${input.name}' not found`)),
	);

export const setEntityPopulatedAt = (
	entityId: string,
	populatedAt: null | string,
	level: PopulationSeedLevel = "full",
	target?: HarnessTarget,
) =>
	getApiClient(target).adminCall((c) =>
		c.testSupport.setEntityPopulatedAt({
			payload: { level, populatedAt },
			params: { entityId: EntityId.make(entityId) },
		}),
	);

export const markEntityPopulated = (
	entityId: string,
	level: PopulationSeedLevel = "full",
	target?: HarnessTarget,
) =>
	Effect.flatMap(DateTime.now, (now) =>
		setEntityPopulatedAt(entityId, DateTime.formatIso(now), level, target),
	);

export const createPluginSchemaAndEntity = (client: Client) =>
	Effect.gen(function* () {
		const { slug, reference } = yield* createPluginSchema(client);
		const entity = yield* createEntity(client, {
			name: "Test Entity",
			entitySchema: reference,
			properties: { title: "Test Title" },
		});
		return { slug, entityId: entity.id };
	});

type GlobalSeedEntityInput = SeedEntityBase & {
	userId?: null;
	client?: undefined;
	target?: HarnessTarget;
};

type SeedEntityBase = {
	name: string;
	externalId?: string;
	providerId: null | string;
	entitySchema: EntitySchemaReference;
	properties: Record<string, unknown>;
};

export const seedEntity = (
	input:
		| GlobalSeedEntityInput
		| (SeedEntityBase & { userId: string; client: Client; target?: undefined }),
) =>
	Effect.gen(function* () {
		const { entitySchema } = input;
		const providerId = input.providerId ? SandboxProviderId.make(input.providerId) : undefined;
		const payload = {
			providerId,
			entitySchema,
			name: input.name,
			properties: input.properties,
			externalId: input.externalId,
		};
		const result = input.client
			? yield* input.client.call((c) => c.entities.create({ payload }))
			: yield* getApiClient(input.target).adminCall((c) =>
					c.testSupport.createGlobalEntity({ payload }),
				);
		const entity = "entity" in result ? result.entity : result;

		return {
			id: entity.id,
			name: input.name,
			userId: input.userId ?? null,
			properties: input.properties,
			externalId: input.externalId,
			providerId: input.providerId,
			entitySchemaSlug: entity.entitySchemaSlug,
		};
	});

export const seedPopulatedEntity = (input: SeedEntityBase & { target?: HarnessTarget }) =>
	Effect.gen(function* () {
		const seeded = yield* seedEntity(input);
		yield* markEntityPopulated(seeded.id, "full", input.target);
		return seeded;
	});

type EntityProvenance = {
	readonly externalId: string;
	readonly providerId: string;
	readonly entitySchemaSlug: string;
};

const entityByProvenanceRecipe = (input: EntityProvenance, globalOnly: boolean) =>
	defineRecipe({
		map: ({ entities }) => Result.succeed(entities.items[0]),
		queries: {
			entities: selectedRows(entityTable, {
				limit: 1,
				selection: {
					id: selectedField(column(entityTable, "id"), EntityId),
					name: selectedField(column(entityTable, "name"), Schema.String),
					populatedAt: selectedField(
						column(entityTable, "populatedAt"),
						Schema.NullOr(IsoDateString),
					),
				},
				where: and(
					eq(column(entityTable, "entitySchemaSlug"), literal(input.entitySchemaSlug)),
					eq(column(entityTable, "externalId"), literal(input.externalId)),
					eq(column(entityTable, "providerId"), literal(input.providerId)),
					...(globalOnly ? [eq(column(entityTable, "ownership"), literal("global"))] : []),
				),
			}),
		},
	});

const getEntityByProvenance = (client: Client, input: EntityProvenance, globalOnly: boolean) =>
	executeRyotQLRecipe(client, entityByProvenanceRecipe(input, globalOnly), {}).pipe(
		Effect.map((row) =>
			requirePresent(
				row,
				`Missing ${globalOnly ? "global" : "visible"} entity for external id '${input.externalId}'`,
			),
		),
	);

export const getGlobalEntityByProvenance = (
	client: Client,
	input: { externalId: string; providerId: string; entitySchemaSlug: string },
) => getEntityByProvenance(client, input, true);

export const waitForEntityPopulated = (
	client: Client,
	input: { externalId: string; providerId: string; entitySchemaSlug: string },
) =>
	pollUntil(
		`global entity '${input.externalId}' populated`,
		Effect.gen(function* () {
			const entity = yield* getGlobalEntityByProvenance(client, input);
			return entity.populatedAt !== null ? entity : null;
		}),
	);
