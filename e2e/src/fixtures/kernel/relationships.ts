import type { ContractPayload, ContractSuccess } from "@ryot-io/contract/client";
import type { DefinitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { RelationshipId } from "@ryot-io/contract/schema/brands";
import {
	and,
	column,
	defineRecipe,
	eq,
	literal,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { Effect, Result } from "effect";

import { requirePresent } from "~/support/assertions";

import type { Client } from "./auth";
import { listRelationshipSchemas, requireRelationshipSchemaBySlug } from "./relationship-schemas";
import { executeRyotQLRecipe, PropertyRecord } from "./ryotql";

type CreateRelationshipBody = ContractPayload<"relationships", "create">;
type CreateRelationshipResult = ContractSuccess<"relationships", "create">;

export const createRelationship = (client: Client, body: CreateRelationshipBody) =>
	Effect.gen(function* () {
		const result: CreateRelationshipResult = yield* client.call((c) =>
			c.relationships.create({ payload: body }),
		);
		const relationship = requirePresent(result.relationship, "Failed to create relationship");
		return relationship;
	});

const relationshipRecipe = (input: {
	readonly sourceEntityId: string;
	readonly targetEntityId: string;
	readonly relationshipSchemaSlug: string;
}) => {
	const relationship = table("relationship", "relationship");
	return defineRecipe({
		map: ({ relationships }) => Result.succeed(relationships.items[0]),
		queries: {
			relationships: selectedRows(relationship, {
				limit: 1,
				selection: {
					id: selectedField(column(relationship, "id"), RelationshipId),
					properties: selectedField(column(relationship, "properties"), PropertyRecord),
				},
				where: and(
					eq(column(relationship, "sourceEntityId"), literal(input.sourceEntityId)),
					eq(column(relationship, "targetEntityId"), literal(input.targetEntityId)),
					eq(column(relationship, "relationshipSchemaSlug"), literal(input.relationshipSchemaSlug)),
				),
			}),
		},
	});
};

export const findRelationshipBySchema = (
	client: Client,
	input: {
		owner: DefinitionOwner;
		sourceEntityId: string;
		targetEntityId: string;
		relationshipSchemaSlug: string;
	},
) =>
	Effect.gen(function* () {
		const { owner } = input;
		const schemas = yield* listRelationshipSchemas(client, {
			owner,
			slugs: [input.relationshipSchemaSlug],
		});
		const relationshipSchema = requireRelationshipSchemaBySlug(
			schemas,
			input.relationshipSchemaSlug,
			owner,
		);
		return requirePresent(
			yield* executeRyotQLRecipe(
				client,
				relationshipRecipe({ ...input, relationshipSchemaSlug: relationshipSchema.id }),
				{},
			),
			`Missing relationship '${input.relationshipSchemaSlug}' for '${input.sourceEntityId}' -> '${input.targetEntityId}'`,
		);
	});
