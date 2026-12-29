import { describe, expect, it } from "bun:test";

import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";
import { savedViewDataSourceAccess, validateRyotQLDocument } from "@ryot-io/ryotql/validator";

import {
	collectionRecommendationSourcesRecipe,
	trendingLatestMediaRecipe,
} from "./discovery-recipes";

const page = (items: readonly unknown[], limit: number) =>
	rowsResult(items, { limit, hasMore: false, nextCursor: null });

describe("trending latest media recipe", () => {
	it("validates the document", () => {
		const recipe = bindRecipe(trendingLatestMediaRecipe({ reference: { kind: "self" } }), {
			limit: 20,
			after: "cursor",
		});
		expect(validateRyotQLDocument(recipe.document, savedViewDataSourceAccess).error).toBeNull();
	});
});

const sources = (count: number) => ({ type: "aggregate", items: [{ count }] });

describe("collection recommendations recipes", () => {
	it("reports a missing collection and counts suggesting members", () => {
		const recipe = bindRecipe(
			collectionRecommendationSourcesRecipe({ reference: { kind: "self" } }),
			{ collectionId: "col" },
		);
		expect(
			Result.getOrThrow(recipe.decode({ data: { sources: sources(0), collection: page([], 2) } })),
		).toBeNull();
		expect(
			Result.getOrThrow(
				recipe.decode({
					data: { sources: sources(3), collection: page([{ id: "col", name: "Shelf" }], 2) },
				}),
			),
		).toMatchObject({ id: "col", name: "Shelf", sourceCount: 3 });
	});
});
