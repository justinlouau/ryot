import { terminalImportRunStatuses } from "@ryot-io/contract/modules/imports/schemas";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { and, asc, eq, inArray, isNotNull, isNull, not, sql } from "drizzle-orm";
import { Effect } from "effect";

import { ingestionRootWorkflows } from "#modules/imports/root-identity";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { DatabaseSession } from "#platform/db/session";
import type { WorkflowIdentity } from "#platform/workflow/identity";
import { importRun } from "#schema/tables/imports";
import { pluginCronSlot } from "#schema/tables/plugin-crons";
import {
	workflowExecution as table,
	workflowStep as step,
} from "#schema/tables/workflow-executions";

const treeFilter = (root: WorkflowIdentity) =>
	and(eq(table.rootWorkflowName, root.workflowName), eq(table.rootExecutionId, root.executionId));

const contentRetention = sql`interval '24 hours'`;
const recordRetention = sql`interval '30 days'`;

export const makeWorkflowGarbageCollectionRepository = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	const expireTrees = Effect.fn("WorkflowGarbageCollectionRepository.expireTrees")(function* (
		now: Date,
		limit: number,
	) {
		yield* session.requireTransaction;
		// A tree completes no earlier than its root, so the root's own bounds skip trees not yet due
		// without reading their members.
		const roots = yield* session.run((db) =>
			db.execute<WorkflowIdentity>(
				sql`
				select root.workflow_name as "workflowName", root.execution_id as "executionId"
				from workflow_execution root
				where root.workflow_name = root.root_workflow_name
					and root.execution_id = root.root_execution_id
					and root.expired_at is null and root.completed_at is not null
					and root.completed_at <= ${now.toISOString()}::timestamptz - ${contentRetention}
					and (
						select case when bool_and(member.status <> 'active') then
							max(member.completed_at) + ${contentRetention} end
						from workflow_execution member
						where member.root_workflow_name = root.workflow_name
							and member.root_execution_id = root.execution_id
					) <= ${now.toISOString()}::timestamptz
					and not exists (
						select 1 from workflow_step clock
						join workflow_execution member on member.workflow_name = clock.workflow_name
							and member.execution_id = clock.execution_id
						where member.root_workflow_name = root.workflow_name
							and member.root_execution_id = root.execution_id
							and clock.kind = 'clock' and clock.exit is null
					)
				order by root.completed_at, root.workflow_name, root.execution_id
				limit ${limit} for update of root skip locked
			`,
				"objects",
			),
		);
		for (const root of roots) {
			yield* session.run((db) => db.update(table).set({ expiredAt: now }).where(treeFilter(root)));
		}
		return roots.length;
	});
	const listPendingCleanup = Effect.fn("WorkflowGarbageCollectionRepository.listPendingCleanup")(
		function* (limit: number) {
			return yield* session.run((db) =>
				db
					.select({ executionId: table.executionId, workflowName: table.workflowName })
					.from(table)
					.where(and(isNotNull(table.expiredAt), isNull(table.clearedAt)))
					.orderBy(asc(table.expiredAt), asc(table.workflowName), asc(table.executionId))
					.limit(limit),
			);
		},
	);
	const clear = Effect.fn("WorkflowGarbageCollectionRepository.clear")(function* (
		identities: ReadonlyArray<WorkflowIdentity>,
		now: Date,
	) {
		const cleared = sql`jsonb_to_recordset(${stableStringify(identities)}::jsonb)
			as cleared("workflowName" text, "executionId" text)`;
		yield* session.run((db) =>
			db.execute(sql`delete from ${step} using ${cleared}
				where workflow_name = cleared."workflowName" and execution_id = cleared."executionId"`),
		);
		yield* session.run((db) =>
			db.execute(sql`update ${table}
				set result = null, payload = null, checkpoint = null, cleared_at = ${now.toISOString()}::timestamptz
				from ${cleared}
				where workflow_name = cleared."workflowName" and execution_id = cleared."executionId"`),
		);
	});
	/**
	 * Whole trees only: admission and step writes find an execution's root through its row. An open
	 * import and a claimed cron slot still ask whether their execution ran, so its tree stays.
	 */
	const deleteTrees = Effect.fn("WorkflowGarbageCollectionRepository.deleteTrees")(function* (
		now: Date,
		limit: number,
	) {
		const [deleted] = yield* session.run((db) =>
			db.execute<{ trees: number }>(
				sql`with root as (
						select root.workflow_name, root.execution_id from ${table} root
						where root.workflow_name = root.root_workflow_name and root.execution_id = root.root_execution_id
							and root.cleared_at <= ${now.toISOString()}::timestamptz - ${recordRetention}
							and not exists (
								select 1 from ${table} member
								where member.root_workflow_name = root.workflow_name
									and member.root_execution_id = root.execution_id
									and (member.cleared_at is null
										or member.cleared_at > ${now.toISOString()}::timestamptz - ${recordRetention})
							)
							and not exists (
								select 1 from ${importRun} where ${and(
									eq(importRun.id, sql`root.execution_id`),
									inArray(sql`root.workflow_name`, ingestionRootWorkflows),
									not(inArray(importRun.status, terminalImportRunStatuses)),
								)}
							)
							and not exists (
								select 1 from ${pluginCronSlot} where ${and(
									pluginCronSlot.pending,
									eq(sql`root.workflow_name`, ScriptExecutionWorkflow._tag),
									eq(
										sql`root.execution_id`,
										sql`${pluginCronSlot.target} || (extract(epoch from ${pluginCronSlot.slot}) * 1000)::bigint`,
									),
								)}
							)
						order by root.cleared_at limit ${limit} for update of root skip locked
					), deleted as (
						delete from ${table} member using root
						where member.root_workflow_name = root.workflow_name
							and member.root_execution_id = root.execution_id
					)
					select count(*)::integer as trees from root`,
				"objects",
			),
		);
		return deleted?.trees ?? 0;
	});
	return { clear, deleteTrees, expireTrees, listPendingCleanup };
});
