import { boolean, snakeCase, text } from "drizzle-orm/pg-core";

import { plugin, pluginInstallation } from "./core";
import { timestamptz } from "./timestamps";

/** The last slot considered for each plugin cron, whether it ran or was skipped. */
export const pluginCronSlot = snakeCase.table("plugin_cron_slot", {
	target: text().primaryKey(),
	/** The slot's run was claimed but may not have been admitted yet. */
	pending: boolean().notNull(),
	slot: timestamptz().notNull(),
	pluginId: text()
		.notNull()
		.references(() => plugin.id, { onDelete: "cascade" }),
	installationId: text().references(() => pluginInstallation.id, { onDelete: "cascade" }),
});
