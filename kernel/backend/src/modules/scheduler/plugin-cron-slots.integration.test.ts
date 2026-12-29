import { expect } from "bun:test";

import { layer } from "@ryot-io/testing/effect-test";
import { randomUuid } from "@ryot-io/testing/random";
import { DateTime, Effect, Layer } from "effect";

import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { WorkflowEngineStore } from "#platform/workflow/engine-store";

import { PluginCronSlots } from "./plugin-cron-slots";

const workflowName = ScriptExecutionWorkflow._tag;

const makeCron = Effect.gen(function* () {
	const slug = `cron-${(yield* randomUuid).slice(0, 8)}`;
	const { pluginId } = yield* installRevisionPackage(revisionPackage(slug));
	const target = `plugin-cron-${slug}-`;
	const slots = yield* PluginCronSlots;
	const store = yield* WorkflowEngineStore;
	const at = (minute: number) => ({
		target,
		pluginId,
		installationId: null,
		slot: new Date(minute * 60_000),
		executionId: `${target}${minute * 60_000}`,
	});
	const start = Effect.fn(function* (minute: number) {
		const { executionId } = at(minute);
		yield* store.admit({
			payload: {},
			account: null,
			parent: undefined,
			identity: { executionId, workflowName },
		});
	});
	return {
		start,
		claim: (minute: number) => slots.claim(at(minute)),
		admitted: (minute: number) => slots.admitted(at(minute)),
		finish: Effect.fn(function* (minute: number) {
			yield* store.complete({
				succeeded: true,
				result: { _tag: "Complete" },
				completedAt: DateTime.toDate(yield* DateTime.now),
				identity: { workflowName, executionId: at(minute).executionId },
			});
		}),
	};
});

layer(
	Layer.merge(PluginCronSlots.layer, WorkflowEngineStore.layer).pipe(
		Layer.provideMerge(revisionDatabaseLayer),
	),
)((test) => {
	test.effect("skips a slot while an earlier run is active and never brings it back", () =>
		Effect.gen(function* () {
			const cron = yield* makeCron;
			expect(yield* cron.claim(1)).toBe(true);
			yield* cron.start(1);
			yield* cron.admitted(1);
			expect(yield* cron.claim(2)).toBe(false);
			yield* cron.finish(1);
			expect(yield* cron.claim(2)).toBe(false);
			expect(yield* cron.claim(1)).toBe(false);
			expect(yield* cron.claim(3)).toBe(true);
		}),
	);

	test.effect("grants a claim again when its run was never admitted", () =>
		Effect.gen(function* () {
			const cron = yield* makeCron;
			expect(yield* cron.claim(1)).toBe(true);
			expect(yield* cron.claim(1)).toBe(true);
			yield* cron.admitted(1);
			expect(yield* cron.claim(1)).toBe(false);
		}),
	);

	test.effect("does not repeat a run that started before slots were recorded", () =>
		Effect.gen(function* () {
			const running = yield* makeCron;
			yield* running.start(1);
			expect(yield* running.claim(2)).toBe(false);
			const finished = yield* makeCron;
			yield* finished.start(1);
			yield* finished.finish(1);
			expect(yield* finished.claim(1)).toBe(false);
			expect(yield* finished.claim(2)).toBe(true);
		}),
	);
});
