import { describe, expect, it } from "bun:test";

import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";
import { savedViewDataSourceAccess, validateRyotQLDocument } from "@ryot-io/ryotql/validator";

import { libraryMediaCountRecipe } from "./lifecycle-list-recipes";

describe("library media count recipe", () => {
	it("validates the count document and decodes the count", () => {
		const recipe = bindRecipe(libraryMediaCountRecipe({ kind: "self" }), {});
		expect(validateRyotQLDocument(recipe.document, savedViewDataSourceAccess).error).toBeNull();
		expect(
			Result.getOrThrow(
				recipe.decode({ data: { library: { type: "aggregate", items: [{ count: 3 }] } } }),
			),
		).toBe(3);
	});
});
