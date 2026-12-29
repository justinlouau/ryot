import { Effect, Layer } from "effect";
import { Workflow } from "effect/workflow";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { WorkflowExecutionStatus } from "#platform/workflow/execution-status";

import { makeWorkflowEngine, type WorkflowEngineOverrides } from "./effect";

export const makeWorkflowEngineTestLayer = (
	overrides?: WorkflowEngineOverrides,
	status: WorkflowExecutionStatus["Service"]["find"] = () =>
		Effect.die("Unexpected WorkflowExecutionStatus.find call"),
) =>
	Layer.merge(
		Layer.succeed(WorkflowEngine, makeWorkflowEngine(overrides)),
		Layer.succeed(WorkflowExecutionStatus, { find: status }),
	);

export const executeTestActivity: WorkflowEngine["Service"]["activityExecute"] = (activity) =>
	Effect.map(Effect.exit(activity.execute), (exit) => new Workflow.Complete({ exit }));
