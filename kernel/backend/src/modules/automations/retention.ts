import { DbError } from "@ryot-io/contract/errors";
import { DateTime, Duration, Effect } from "effect";

import { ScriptRunRepository } from "#modules/scripts/history/repository";
import { AppConfig } from "#platform/config/service";

import { makeAutomationTriggerRepository } from "./trigger-repository";

const PAYLOAD_RETENTION = Duration.hours(24);

export const makeAutomationRetention = Effect.gen(function* () {
	const config = yield* AppConfig;
	const runs = yield* ScriptRunRepository;
	const triggers = yield* makeAutomationTriggerRepository;

	const runBatch = Effect.fn("AutomationRetention.runBatch")(function* (now: Date, limit: number) {
		if (!Number.isFinite(now.getTime()) || !Number.isSafeInteger(limit) || limit < 1) {
			return yield* new DbError({
				message: "Automation retention requires a valid time and positive integer limit",
			});
		}
		const before = (age: Duration.Duration) =>
			DateTime.toDate(DateTime.subtractDuration(DateTime.makeUnsafe(now), age));
		const historyBefore = before(Duration.days(config.automations.historyRetentionDays));
		const prunedTriggers = yield* triggers.prunePayloads({
			limit,
			prunedAt: now,
			before: before(PAYLOAD_RETENTION),
		});
		const failedOrphans = yield* runs.failOrphaned({ now, limit });
		const clearedScriptPins = yield* runs.clearExpiredScriptPins({ now, limit });
		const deletedRuns = yield* runs.deleteExpired({ now, limit, before: historyBefore });
		const deletedTriggers = yield* triggers.deleteExpired({ limit, before: historyBefore });
		const counts = {
			deletedRuns: deletedRuns.length,
			failedOrphans: failedOrphans.length,
			prunedTriggers: prunedTriggers.length,
			deletedTriggers: deletedTriggers.length,
			clearedScriptPins: clearedScriptPins.length,
		};
		return { ...counts, more: Object.values(counts).some((count) => count === limit) };
	});

	return { runBatch };
});
