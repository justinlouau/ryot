import type { EnrichmentState } from "@ryot-io/contract/modules/entities/schemas";
import { column, eq, literal, table } from "@ryot-io/ryotql";
import { Effect } from "effect";

import type { Client } from "./auth";
import { getEntity } from "./entities";
import { pollUntil } from "./polling";
import { countRecipe, executeAdminRyotQLRecipe } from "./ryotql";

const translation = table("entityTranslation", "translation");

export const countEntityTranslations = (entityId: string) =>
	executeAdminRyotQLRecipe(
		countRecipe(translation, { where: eq(column(translation, "entityId"), literal(entityId)) }),
		{},
	);

export const pollEntityUntilTranslationAvailability = (
	client: Client,
	entityId: string,
	target: EnrichmentState["availability"],
) =>
	pollUntil(
		`entity '${entityId}' translation availability=${target}`,
		Effect.gen(function* () {
			const entity = yield* getEntity(client, entityId);
			return entity.translationStatus.availability === target ? entity : null;
		}),
	);
