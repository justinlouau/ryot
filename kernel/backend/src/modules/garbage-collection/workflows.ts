import { DateTime, Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";

import { makeWorkflowGarbageCollectionRepository } from "./workflow-repository";

const TREES = 100;
const EXECUTIONS = 1_000;

export const collectExpiredWorkflows = Effect.fn("WorkflowGarbageCollector.runBatch")(function* () {
	const session = yield* DatabaseSession;
	const repository = yield* makeWorkflowGarbageCollectionRepository;
	const now = DateTime.toDate(yield* DateTime.now);
	const expiredTrees = yield* session.transaction(repository.expireTrees(now, TREES));
	const executions = yield* repository.listPendingCleanup(EXECUTIONS);
	if (executions.length > 0) {
		yield* session.transaction(repository.clear(executions, now));
	}
	const deletedTrees = yield* repository.deleteTrees(now, TREES);
	return {
		expiredTrees,
		deletedTrees,
		clearedExecutions: executions.length,
		more: expiredTrees === TREES || deletedTrees === TREES || executions.length === EXECUTIONS,
	};
});
