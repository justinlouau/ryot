import { describe, expect, it } from "bun:test";

import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";
import { savedViewDataSourceAccess, validateRyotQLDocument } from "@ryot-io/ryotql/validator";

import { mediaActivityRecipe } from "./activity-recipes";

describe("media activity recipe", () => {
	it("validates the document", () => {
		expect(
			validateRyotQLDocument(
				bindRecipe(mediaActivityRecipe({ kind: "self" }), {}).document,
				savedViewDataSourceAccess,
			).error,
		).toBeNull();
	});

	it("reads the empty sums of a quiet year as zero", () => {
		const decoded = bindRecipe(mediaActivityRecipe({ kind: "self" }), {}).decode({
			data: {
				reviews: { type: "aggregate", items: [{ reviews: 0 }] },
				figures: {
					type: "aggregate",
					items: [{ minutes: null, finished: null, minutesMissing: null }],
				},
				days: {
					items: [],
					type: "aggregate",
					pageInfo: { limit: 100, hasMore: false, nextCursor: null },
				},
				mediaTypes: {
					items: [],
					type: "aggregate",
					pageInfo: { limit: 100, hasMore: false, nextCursor: null },
				},
			},
		});
		expect(Result.getOrThrow(decoded).figures).toEqual({
			minutes: 0,
			reviews: 0,
			finished: 0,
			minutesMissing: 0,
		});
	});
});
