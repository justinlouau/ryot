import { statementTriggers, type TransitionTable } from "./statement-triggers";

export const relationshipCountKey =
	"source_entity_id, relationship_schema_slug, relationship_schema_plugin_id, user_id";

const changes: Readonly<Record<TransitionTable, string>> = {
	new_rows: `select ${relationshipCountKey}, 1 as change from new_rows`,
	old_rows: `select ${relationshipCountKey}, -1 as change from old_rows`,
};

// Triggers, because cascades, restores and migrations change relationships too. Each statement adds
// its own rows instead of updating a total, so writers that credit the same entity never wait for or
// deadlock with each other. Creating the triggers blocks writers until the first count commits.
export const relationshipCountStatements = [
	...statementTriggers({
		tables: ["relationship"],
		trigger: "relationship_count",
		function: "relationship_count",
		body: ({ rows }) => `insert into relationship_count (${relationshipCountKey}, count)
	select ${relationshipCountKey}, sum(change)
	from (${rows.map((table) => changes[table]).join(" union all ")}) changed
	group by ${relationshipCountKey} having sum(change) <> 0`,
	}),
	`insert into relationship_count (${relationshipCountKey}, count, settled)
select ${relationshipCountKey}, count(*), true from relationship
where not exists (select 1 from relationship_count)
group by ${relationshipCountKey}`,
];
