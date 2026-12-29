import { unknownToMessage } from "@ryot-io/contract/errors";
import { ImportRunFailureReason } from "@ryot-io/contract/modules/imports/schemas";
import { stampedBoundaryReasonOfError } from "@ryot-io/contract/modules/scripts/boundary-reason";
import { Schema } from "effect";

import { IngestionPayloadError } from "#modules/assets/storage/ingestion-payloads";

export class ImportRunError extends Schema.TaggedError<
	ImportRunError,
	{ readonly brand: unique symbol }
>()("ImportRunError", {
	message: Schema.String,
	reason: Schema.optional(ImportRunFailureReason),
	/** The plugin refused the run and `reason` tells its owner why, so nothing here is broken. */
	refused: Schema.optionalKey(Schema.Literal(true)),
}) {}

const failureOf = (cause: unknown): Pick<ImportRunError, "reason" | "refused"> => {
	if (cause instanceof IngestionPayloadError) {
		return {
			reason: {
				code:
					cause.kind === "unavailable" ? "captured-input-unavailable" : "captured-input-corrupt",
			},
		};
	}
	const boundary = stampedBoundaryReasonOfError(cause);
	return boundary?.code === "operation-rejected"
		? { refused: true, reason: { detail: boundary.reason, code: "input-transformation-failed" } }
		: {};
};

export const toWorkflowError = (cause: unknown) => {
	if (cause instanceof ImportRunError) {
		return cause;
	}
	return new ImportRunError({ message: unknownToMessage(cause), ...failureOf(cause) });
};
