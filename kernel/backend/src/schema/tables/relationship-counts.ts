import { sql } from "drizzle-orm";
import { bigint, boolean, index, integer, snakeCase, text } from "drizzle-orm/pg-core";

/**
 * How many relationships of a schema an entity is the source of, as changes to add up. Deleting the
 * relationships an entity or user takes with it brings their sums to zero, so no row needs a foreign key.
 */
export const relationshipCount = snakeCase.table(
	"relationship_count",
	{
		userId: text(),
		count: integer().notNull(),
		sourceEntityId: text().notNull(),
		relationshipSchemaPluginId: text(),
		relationshipSchemaSlug: text().notNull(),
		settled: boolean().notNull().default(false),
		id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
	},
	(table) => [
		index("relationship_count_source_schema_idx").on(
			table.sourceEntityId,
			table.relationshipSchemaSlug,
		),
		index("relationship_count_unsettled_idx")
			.on(table.id)
			.where(sql`not ${table.settled}`),
	],
);
