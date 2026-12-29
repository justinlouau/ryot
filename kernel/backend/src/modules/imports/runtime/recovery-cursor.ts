import { ImportRunId } from "@ryot-io/contract/schema/brands";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { Schema } from "effect";

export const RECOVERY_PAGE_SIZE = 100;

export const IngestionRecoveryCursor = Schema.Struct({ id: ImportRunId, createdAt: IsoUtcString });
export type IngestionRecoveryCursor = typeof IngestionRecoveryCursor.Type;

/** Where the page after `rows` starts, or null when `rows` is the last one. */
export const nextRecoveryCursor = (
	rows: ReadonlyArray<{ readonly id: string; readonly createdAt: Date }>,
): null | IngestionRecoveryCursor => {
	const last = rows.at(-1);
	return rows.length < RECOVERY_PAGE_SIZE || last === undefined
		? null
		: { id: ImportRunId.make(last.id), createdAt: IsoUtcString.make(last.createdAt.toISOString()) };
};
