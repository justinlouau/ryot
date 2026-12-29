import { isDeepStrictEqual } from "node:util";

import {
	librarySummaryKind,
	librarySummaryProperties,
	librarySummarySourceRecipe,
} from "@ryot-io/media-plugin/shared/library-summary";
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
import { Effect, Result, Schema } from "effect";

import type { Client } from "~/fixtures/kernel/auth";
import { getEntity } from "~/fixtures/kernel/entities";
import { pollUntil } from "~/fixtures/kernel/polling";
import { executeRyotQLRecipe } from "~/fixtures/kernel/ryotql";

import { mediaRecipes } from "./entity-schemas";

const storedSummaryRecipe = (entityId: string) => {
	const membership = table("relationship", "membership");
	return defineRecipe({
		map: ({ memberships }) => Result.succeed(memberships.items[0]),
		queries: {
			memberships: selectedRows(membership, {
				limit: 1,
				where: and(
					eq(column(membership, "sourceEntityId"), literal(entityId)),
					eq(column(membership, "relationshipSchemaSlug"), literal("in-media-library")),
				),
				selection: {
					projection: selectedField(column(membership, "projection"), Schema.Unknown),
					status: selectedField(column(membership, "projectionStatus"), Schema.String),
				},
			}),
		},
	});
};

/** Waits until the entity's stored library summary is current and equals live computation. */
export const waitForLibrarySummary = (client: Client, entityId: string) =>
	Effect.gen(function* () {
		const entity = yield* getEntity(client, entityId);
		const kind = librarySummaryKind(entity.entitySchemaSlug);
		return yield* pollUntil(
			`library summary for ${entityId}`,
			Effect.gen(function* () {
				const [live] = yield* mediaRecipes.execute(client, librarySummarySourceRecipe({ kind }), {
					entityIds: [entityId],
				});
				const stored = yield* executeRyotQLRecipe(client, storedSummaryRecipe(entityId), {});
				return live &&
					stored?.status === "ready" &&
					isDeepStrictEqual(stored.projection, librarySummaryProperties(live))
					? live
					: null;
			}),
		);
	});
