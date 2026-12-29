import { sql } from "drizzle-orm";

import { importRun } from "#schema/tables/imports";

/** A delivery accepted but not yet given what executes it, so it holds no place in its integration's order. */
export const isUnreleasedDelivery = () =>
	sql`(${importRun.status} in ('pending', 'blocked') and ${importRun.blockDeadline} is not null and ${importRun.plan} is null)`;
