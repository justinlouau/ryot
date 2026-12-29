import { DbError } from "@ryot-io/contract/errors";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { DatabaseSession } from "#platform/db/session";
import { WorkflowEngineStore } from "#platform/workflow/engine-store";
import { pluginCronSlot as table } from "#schema/tables/plugin-crons";

export type PluginCronSlot = {
	readonly slot: Date;
	/** Names the cron, and starts the execution ID of each of its runs. */
	readonly target: string;
	readonly pluginId: string;
	readonly executionId: string;
	readonly installationId: null | string;
};

export class PluginCronSlots extends Context.Service<PluginCronSlots>()(
	"@ryot-io/kernel-backend/modules/scheduler/plugin-cron-slots/PluginCronSlots",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const store = yield* WorkflowEngineStore;

			/**
			 * Whether the slot should run. Each slot is considered once: it is skipped while an earlier run
			 * of the same cron is active, and a skipped slot never comes back. A claim whose run was lost
			 * before admission is granted again.
			 */
			const claim = Effect.fn("PluginCronSlots.claim")(function* (input: PluginCronSlot) {
				const { slot, target, pluginId, executionId, installationId } = input;
				return yield* session.transaction(
					Effect.gen(function* () {
						const inserted = yield* session.run((db) =>
							db
								.insert(table)
								.values({ slot, target, pluginId, pending: true, installationId })
								.onConflictDoNothing()
								.returning({ target: table.target }),
						);
						const [last] = yield* session.run((db) =>
							db.select().from(table).where(eq(table.target, target)).for("update"),
						);
						if (!last) {
							return yield* new DbError({ message: "Plugin cron slot returned no row" });
						}
						if (
							inserted.length === 0 &&
							(slot < last.slot || (slot.getTime() === last.slot.getTime() && !last.pending))
						) {
							return false;
						}
						const workflowName = ScriptExecutionWorkflow._tag;
						const pending =
							!(yield* store.hasActive(workflowName, target)) &&
							(yield* store.find({ executionId, workflowName })) === undefined;
						yield* session.run((db) =>
							db.update(table).set({ slot, pending }).where(eq(table.target, target)),
						);
						return pending;
					}),
				);
			});
			const admitted = Effect.fn("PluginCronSlots.admitted")(function* (input: PluginCronSlot) {
				yield* session.run((db) =>
					db
						.update(table)
						.set({ pending: false })
						.where(and(eq(table.target, input.target), eq(table.slot, input.slot))),
				);
			});
			return { claim, admitted };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(WorkflowEngineStore.layer),
	);
}
