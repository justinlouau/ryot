import { describe, expect, it } from "bun:test";

import { bindRecipe, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";

import { creatorFixtureRecipes } from "../tests/client/creator/recipes";

const OVERVIEW_RECIPE = bindRecipe(
	creatorFixtureRecipes.overviewRecipe({ reference: { kind: "self" } }),
	{ entityId: "creator-1" },
);
describe("media creator recipes", () => {
	it("decodes a missing creator as an empty page for every credit target", () => {
		const overview = OVERVIEW_RECIPE.decode({
			data: { credits: rowsResult([], { limit: 1, hasMore: false, nextCursor: null }) },
		});

		expect(overview).toMatchObject({
			success: {
				movie: { items: [], pageInfo: { hasMore: false } },
				"video-game-group": { items: [], pageInfo: { hasMore: false } },
			},
		});
	});
});
