import { describe, expect } from "bun:test";

import { it } from "@ryot-io/testing/effect-test";
import { Effect, Schema } from "effect";

import { Filter } from "./schemas";

describe("filter schemas", () => {
	it.effect("decodes nested and, or and not trees", () =>
		Effect.gen(function* () {
			const filter = {
				type: "and",
				filters: [
					{ field: "level", operator: "anyOf", values: ["beginner"] },
					{
						type: "or",
						filters: [
							{ type: "not", filter: { field: "name", value: "note", operator: "contains" } },
							{ days: 7, field: "added", operator: "withinLastDays" },
						],
					},
				],
			};
			expect(yield* Schema.decodeEffect(Filter)(filter)).toEqual<unknown>(filter);
		}),
	);
});
