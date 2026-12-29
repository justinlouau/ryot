import { executeRyotqlRecipe, type ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	isNotNull,
	join,
	parameters,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";

import { catalogMessage } from "../../shared/messages.generated";
import type { ImportEntityRef } from "./schemas";

const required = { required: true } as const;

const storedTitleRecipe = (() => {
	const args = parameters({
		fields: {
			externalId: {
				type: "string",
				validation: required,
				description: "Provider ID of the title",
				label: catalogMessage("query-parameter.id"),
			},
			providerSlug: {
				type: "string",
				validation: required,
				description: "Provider the ID belongs to",
				label: catalogMessage("query-parameter.reference"),
			},
			entitySchemaSlug: {
				type: "string",
				validation: required,
				description: "Media type of the title",
				label: catalogMessage("query-parameter.media-type"),
			},
		},
	});
	const entity = table("entity", "title");
	const provider = table("sandboxProvider", "titleProvider");
	return defineRecipe({
		parameters: args.schema,
		map: ({ titles }) =>
			Result.succeed(titles.items.length === 1 ? (titles.items[0]?.entityId ?? null) : null),
		queries: {
			titles: selectedRows(entity, {
				limit: 2,
				orderBy: [ascending(column(entity, "id"))],
				selection: { entityId: selectedField(column(entity, "id"), Schema.String) },
				joins: [join("inner", provider, eq(column(entity, "providerId"), column(provider, "id")))],
				where: and(
					isNotNull(column(entity, "populatedAt")),
					eq(column(provider, "slug"), args.value("providerSlug")),
					eq(column(entity, "externalId"), args.value("externalId")),
					schemaOwnerPredicate(entity, "entitySchemaPluginId", { kind: "self" }),
					eq(column(entity, "entitySchemaSlug"), args.value("entitySchemaSlug")),
				),
			}),
		},
	});
})();

/** The entity of a title whose details Ryot already has, or null when an import has to fetch them. */
export const storedTitle = (ref: ImportEntityRef, host: Pick<ScriptHost, "executeRyotql">) =>
	ref.kind === "resolved"
		? executeRyotqlRecipe(host.executeRyotql, storedTitleRecipe, {
				externalId: ref.externalId,
				providerSlug: ref.providerSlug,
				entitySchemaSlug: ref.entitySchemaSlug,
			})
		: Effect.succeed(null);
