import { expect, it } from "bun:test";

import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";
import { arrayContaining, objectContaining } from "@ryot-io/testing/matchers";

import {
	workoutExercisePreviousValuesRecipe,
	workoutHistoryRecipe,
} from "./workout-history-recipes";

it("limits history to workouts containing the exercise before the anchor and excludes the current workout", () => {
	const recipe = bindRecipe(workoutHistoryRecipe({ reference: { kind: "self" } }), {
		exerciseId: "exercise-1",
		excludeWorkoutId: "workout-current",
		beforeStartedAt: "2026-02-01T10:00:00.000Z",
	});
	const query = recipe.document.queries.workouts;
	expect(query?.where).toEqual<unknown>(
		objectContaining({
			type: "and",
			predicates: arrayContaining([
				objectContaining({
					operator: "lt",
					type: "comparison",
					right: {
						type: "cast",
						target: "date",
						expr: { type: "literal", value: "2026-02-01T10:00:00.000Z" },
					},
				}),
				objectContaining({
					operator: "neq",
					type: "comparison",
					right: { type: "literal", value: "workout-current" },
				}),
				objectContaining({
					type: "exists",
					query: objectContaining({
						from: { table: "event", alias: "historyWorkoutSet" },
						where: objectContaining({
							predicates: arrayContaining([
								objectContaining({
									right: { type: "literal", value: "exercise-1" },
									left: { type: "column", field: "entityId", tableAlias: "historyWorkoutSet" },
								}),
								objectContaining({
									right: { field: "id", type: "column", tableAlias: "historyWorkout" },
									left: {
										type: "column",
										field: "sessionEntityId",
										tableAlias: "historyWorkoutSet",
									},
								}),
							]),
						}),
					}),
				}),
			]),
		}),
	);
});

it("limits previous values to the same exercise kind before the anchor and outside the current workout", () => {
	const recipe = bindRecipe(workoutExercisePreviousValuesRecipe({ reference: { kind: "self" } }), {
		exerciseId: "exercise-1",
		recordedKind: "reps_and_weight",
		excludeWorkoutId: "workout-current",
		beforeStartedAt: "2026-02-01T10:00:00.000Z",
	});
	const query = recipe.document.queries.sets;
	const where = JSON.stringify(query?.where);
	expect(where).toContain('"path":["exerciseKind"]');
	expect(where).toContain('"value":"reps_and_weight"');
	expect(where).toContain('"operator":"lt"');
	expect(where).toContain('"value":"2026-02-01T10:00:00.000Z"');
	expect(where).toContain('"operator":"neq"');
	expect(where).toContain('"value":"workout-current"');
});
