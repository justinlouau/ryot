import type { WorkflowIdentity } from "#platform/workflow/identity";

const importWorkflow = "ProcessImportRunWorkflow";
const integrationWorkflow = "ProcessIntegrationRunWorkflow";
export const ingestionRootWorkflows = [importWorkflow, integrationWorkflow];

export const ingestionRootIdentity = (run: {
	readonly id: string;
	readonly integrationId: null | string;
}): WorkflowIdentity => ({
	executionId: run.id,
	workflowName: run.integrationId === null ? importWorkflow : integrationWorkflow,
});
