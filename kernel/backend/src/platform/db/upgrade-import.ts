import type { IngestionScope } from "@ryot-io/contract/modules/imports/ingestion";
import { sql, type SQLWrapper } from "drizzle-orm";

export const activeUpgradeImport = (
	scope: IngestionScope,
	pluginId: SQLWrapper,
) => sql<boolean>`exists (
	select 1 from import_run r
	join plugin_installation i on i.id = r.plugin_installation_id and i.user_id = r.user_id
	join upgrade_outcome o on o.user_id = r.user_id and o.admission_key = r.admission_key
	where r.id = ${scope.runId} and r.user_id = ${scope.userId} and i.plugin_id = ${pluginId}
	and r.integration_id is null and r.status in ('pending', 'running')
	and (o.run_id = r.id or o.run_id is null)
)`;
