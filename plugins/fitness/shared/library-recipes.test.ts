import { expect, it } from "bun:test";

import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { userFitnessLibraryRecipe } from "./library-recipes";

it("rejects a missing fitness library row", () => {
	const recipe = bindRecipe(userFitnessLibraryRecipe({ kind: "self" }), {});
	expect(
		recipe.decode({
			data: {
				fitnessLibrary: {
					items: [],
					type: "rows",
					pageInfo: { limit: 2, hasMore: false, nextCursor: null },
				},
			},
		})._tag,
	).toBe("Failure");
});
