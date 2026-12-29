import { describe, expect, it } from "bun:test";

import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { workoutRecordRangeArguments, workoutRecordRangeRecipe } from "./workout-record-recipes";

describe("workout record recipes", () => {
	it("narrows a range read to later sets whose candidate may lie in a changed bound", () => {
		const records = bindRecipe(workoutRecordRangeRecipe, {
			exerciseId: "exercise-1",
			...workoutRecordRangeArguments({
				excluded: ["set-9"],
				from: "2026-01-02T00:00:00.000Z",
				bounds: [{ above: 50, atMost: 80, type: "one_rm", kind: "reps_and_weight" }],
			}),
		});
		const where = JSON.stringify(records.document.queries.records?.where);
		expect(where).toContain('"value":"2026-01-02T00:00:00.000Z"');
		expect(where).toContain('"value":"set-9"');
		expect(where).toContain('"path":["oneRm"]');
		expect(where).toContain('"value":50,');
		expect(where).toContain('"value":80,');
	});

	it("reads each record type over its widest changed bound across exercise kinds", () => {
		expect(
			workoutRecordRangeArguments({
				excluded: [],
				from: "2026-01-02T00:00:00.000Z",
				bounds: [
					{ above: 50, atMost: 80, type: "weight", kind: "reps_and_weight" },
					{ above: 20, atMost: 60, kind: "reps", type: "weight" },
				],
			}),
		).toEqual<unknown>({ weightAbove: 20, weightAtMost: 80, from: "2026-01-02T00:00:00.000Z" });
	});
});
