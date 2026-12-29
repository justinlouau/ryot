import { Context, type Effect } from "effect";

import type { WorkflowIdentity } from "./identity";

/** `settled` includes executions whose result was cleared, which the engine can no longer poll. */
export class WorkflowExecutionStatus extends Context.Service<
	WorkflowExecutionStatus,
	{ readonly find: (identity: WorkflowIdentity) => Effect.Effect<"active" | "missing" | "settled"> }
>()("@ryot-io/kernel-backend/platform/workflow/execution-status/WorkflowExecutionStatus") {}
