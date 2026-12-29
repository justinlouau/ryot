import type { genericImportWorkflowResultSchema } from "@ryot-io/plugin-backend-sdk/imports";

import type { MediaIntegrationAdapterResult } from "./schemas";

/** Reports that an integration's source could not be read, which fails its run. */
export const sourceFailureIssue = (
	code: NonNullable<MediaIntegrationAdapterResult["sourceFailure"]>,
	segment = 0,
): (typeof genericImportWorkflowResultSchema.Type)["issues"][number] => ({
	severity: "error",
	attribution: null,
	operationId: null,
	recordKind: "source",
	reason: { code, key: null },
	id: `integration-source-failure:${segment}`,
});
