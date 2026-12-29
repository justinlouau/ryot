import type { SandboxRunError } from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import type { SandboxExecutionSubject } from "@ryot-io/contract/modules/scripts/schemas";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { SandboxExecutionGrants } from "@ryot-io/sandbox/host/invocation";
import { Context, type Effect, type Scope } from "effect";
import type { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import type { ScriptExecutionGrants } from "#modules/scripts/executions/workflow-payload";

export class KernelWorkflowReferences extends Context.Service<
	KernelWorkflowReferences,
	{
		readonly resolveArtifactGrants: (
			input: unknown,
			subject: SandboxExecutionSubject,
			grants: undefined | ScriptExecutionGrants,
		) => Effect.Effect<undefined | SandboxExecutionGrants, SandboxRunError, Scope.Scope>;
		readonly execute: (
			workflowSlug: string,
			input: JsonValue,
			lane: ExecutionLane,
			executionId: string,
			parentExecutionId: string,
			callerAuthority: ScriptExecutionPrincipal,
			artifactOwnerExecutionId?: string,
		) => Effect.Effect<JsonValue, SandboxRunError, WorkflowEngine | WorkflowInstance>;
	}
>()(
	"@ryot-io/kernel-backend/modules/scripts/registry/kernel-workflow-references/KernelWorkflowReferences",
) {}
