import { Effect, Schema } from "effect";
import { Workflow } from "effect/workflow";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { awaitWorkflowSettled } from "./execution-notifications";
import { WorkflowExecutionStatus } from "./execution-status";
import type { WorkflowIdentity } from "./identity";

// An execution known only by name, whose workflow may not be registered in this process.
const namedWorkflow = (identity: WorkflowIdentity) =>
	Workflow.make(identity.workflowName, {
		error: Schema.Unknown,
		success: Schema.Unknown,
		payload: Schema.Struct({}),
		idempotencyKey: () => identity.executionId,
	});

export const interruptWorkflowAndWait = Effect.fn("workflow.interruptAndWait")(function* (
	workflow: Workflow.Any,
	executionId: string,
) {
	const engine = yield* WorkflowEngine;
	const identity = { executionId, workflowName: workflow._tag };
	yield* engine.interrupt(workflow, executionId);
	yield* awaitWorkflowSettled({
		backstop: "1 second",
		identities: [identity],
		isSettled: (status) => status !== "active",
		read: (yield* WorkflowExecutionStatus).find(identity),
	});
});

export const interruptExecutionAndWait = (identity: WorkflowIdentity) =>
	interruptWorkflowAndWait(namedWorkflow(identity), identity.executionId);

export const interruptExecution = (identity: WorkflowIdentity) =>
	Effect.flatMap(WorkflowEngine, (engine) =>
		engine.interrupt(namedWorkflow(identity), identity.executionId),
	);
