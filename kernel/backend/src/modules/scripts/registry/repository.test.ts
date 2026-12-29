import { describe, expect } from "bun:test";

import type { WorkflowDurableCallRequest } from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import { it } from "@ryot-io/testing/effect-test";

import { isWorkflowCallTarget } from "./repository";

const activity = {
	index: 0,
	name: "activity",
	kind: "activity",
	args: { input: {}, scriptSlug: "activity.test" },
} satisfies WorkflowDurableCallRequest;

describe("workflow call script resolution", () => {
	it("dispatches activity requests only to operations", () => {
		expect(isWorkflowCallTarget(activity, { kind: "operation" })).toBe(true);
		for (const kind of ["fold", "workflow", "provider", "automation"] as const) {
			expect(isWorkflowCallTarget(activity, { kind })).toBe(false);
		}
	});

	it("dispatches children only to workflow scripts", () => {
		const child = {
			index: 0,
			name: "child",
			kind: "child",
			args: { input: {}, workflowSlug: "workflow.test" },
		} satisfies WorkflowDurableCallRequest;
		expect(isWorkflowCallTarget(child, { kind: "workflow" })).toBe(true);
		expect(isWorkflowCallTarget(child, { kind: "operation" })).toBe(false);
	});
});
