import { describe, expect } from "bun:test";

import { SandboxScriptId } from "@ryot-io/contract/schema/brands";
import { layer, withLayer } from "@ryot-io/testing/effect-test";
import { isNotNull, sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { isolatedDatabaseLayer } from "#testing/isolated-database";
import { ExecutedStatements, explainingDatabaseLayer } from "#testing/query-plan.test-support";

import { ScriptRunRepository } from "./repository";

const started = new Date("2026-09-15T00:00:00.000Z");
const restarted = new Date("2026-09-15T00:01:00.000Z");
const finished = new Date("2026-09-15T00:02:00.000Z");
const run = {
	pluginId: null,
	executionUserId: null,
	pluginRevisionId: null,
	id: "workflow-execution",
	scriptContentHash: "hash",
	kind: "workflow" as const,
	pluginConfigRevisionId: null,
	scriptSlug: "kernel.workflow",
	sandboxScriptId: SandboxScriptId.make("kernel-script"),
};
const outcome = { logs: [], error: null, timing: null, output: "done", failureKind: null };

describe("ScriptRunRepository", () => {
	layer(ScriptRunRepository.layer.pipe(Layer.provideMerge(revisionDatabaseLayer)))((test) => {
		test.effect("records a workflow run once and keeps its first settlement", () =>
			Effect.gen(function* () {
				const runs = yield* ScriptRunRepository;
				yield* (yield* DatabaseSession).run((db) =>
					db
						.insert(tables.sandboxScript)
						.values({
							name: "Workflow",
							source: "source",
							id: "kernel-script",
							contentHash: "hash",
							compiledCode: "code",
							slug: "kernel.workflow",
							metadata: { kind: "workflow", runtimeImports: [] },
						}),
				);
				yield* runs.startWorkflow(run, started);
				yield* runs.startWorkflow(run, restarted);
				expect(yield* runs.findById(run.id)).toMatchObject({
					triggerId: null,
					kind: "workflow",
					finishedAt: null,
					status: "running",
					queuedAt: started.toISOString(),
					startedAt: started.toISOString(),
					artifactsExpireAt: started.toISOString(),
				});
				yield* runs.finishWorkflow(run.id, "succeeded", outcome, finished);
				yield* runs.finishWorkflow(
					run.id,
					"failed",
					{
						...outcome,
						output: null,
						failureKind: "sandbox-timeout",
						error: { message: "late", code: "sandbox-timeout" },
					},
					restarted,
				);
				expect(yield* runs.findById(run.id)).toMatchObject({
					error: null,
					output: "done",
					status: "succeeded",
					finishedAt: finished.toISOString(),
				});
			}),
		);

		test.effect("keeps an output with a NUL character exactly as the script returned it", () =>
			Effect.gen(function* () {
				const runs = yield* ScriptRunRepository;
				yield* (yield* DatabaseSession).run((db) =>
					db
						.insert(tables.sandboxScript)
						.values({
							name: "Binary",
							source: "source",
							contentHash: "hash",
							id: "binary-script",
							compiledCode: "code",
							slug: "kernel.binary",
							metadata: { kind: "workflow", runtimeImports: [] },
						}),
				);
				const binary = {
					...run,
					id: "binary-execution",
					scriptSlug: "kernel.binary",
					sandboxScriptId: SandboxScriptId.make("binary-script"),
				};
				const output = { nested: ["\u0000"], thumbnail: "\u00ff\u00d8\u0000JFIF" };
				yield* runs.startWorkflow(binary, started);
				yield* runs.finishWorkflow(binary.id, "succeeded", { ...outcome, output }, finished);
				expect(yield* runs.findById(binary.id)).toMatchObject({ output, status: "succeeded" });
			}),
		);
	});

	withLayer(() =>
		ScriptRunRepository.layer.pipe(
			Layer.provideMerge(explainingDatabaseLayer),
			Layer.provideMerge(isolatedDatabaseLayer("script_run_pins")),
		),
	).effect("clears expired settled pins by key, without reading runs that keep theirs", () =>
		Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const runs = yield* ScriptRunRepository;
			yield* session.run((db) =>
				db.execute(sql`
							insert into sandbox_script (id, slug, name, content_hash, compiled_code, source, metadata)
							values ('script', 'kernel.script', 'Script', 'hash', 'code', 'source', '{"kind":"workflow","runtimeImports":[]}')
						`),
			);
			yield* session.run((db) =>
				db.execute(sql`
							insert into automation_trigger (id, depth, execution_id, root_execution_id, occurred_at, lane, category, source, operation, resource_kind, initiator_kind, payload_pruned_at)
							values ('trigger', 0, 'execution', 'execution', now(), 'interactive', 'change', 'api', 'create', 'entity', 'system', now())
						`),
			);
			yield* session.run((db) =>
				db.execute(sql`
							insert into script_run (id, kind, status, script_slug, script_content_hash, sandbox_script_id, queued_at, artifacts_expire_at)
							select 'cleared-' || g, 'workflow', 'failed', 'kernel.script', 'hash', null, timestamptz '2026-09-01' + g * interval '1 second', timestamptz '2026-09-01' + g * interval '1 second'
							from generate_series(1, 3000) g
						`),
			);
			yield* session.run((db) =>
				db.execute(sql`
							insert into script_run (id, kind, status, script_slug, script_content_hash, sandbox_script_id, queued_at, artifacts_expire_at, trigger_id, hook_slug, hook_name)
							select 'retained-' || g, 'after-hook', 'succeeded', 'kernel.script', 'hash', 'script', timestamptz '2026-09-10', timestamptz '2026-09-20' + g * interval '1 second', 'trigger', 'hook', 'Hook'
							from generate_series(1, 1000) g
						`),
			);
			yield* session.run((db) =>
				db.execute(sql`
							insert into script_run (id, kind, status, script_slug, script_content_hash, sandbox_script_id, queued_at, artifacts_expire_at)
							values
								('running', 'workflow', 'running', 'kernel.script', 'hash', 'script', '2026-09-14', '2026-09-14'),
								('failed', 'workflow', 'failed', 'kernel.script', 'hash', 'script', '2026-09-13', '2026-09-13'),
								('succeeded', 'workflow', 'succeeded', 'kernel.script', 'hash', 'script', '2026-09-12', '2026-09-12')
						`),
			);
			yield* session.run((db) => db.execute(sql`analyze script_run`));
			expect(yield* runs.clearExpiredScriptPins({ limit: 1, now: started })).toEqual([
				{ id: "succeeded" },
			]);
			expect(yield* runs.clearExpiredScriptPins({ limit: 10, now: started })).toEqual([
				{ id: "failed" },
			]);
			expect(yield* runs.clearExpiredScriptPins({ limit: 10, now: started })).toEqual([]);
			expect(
				yield* session.run((db) =>
					db
						.select({ kind: tables.scriptRun.kind, pinned: sql<number>`count(*)::int` })
						.from(tables.scriptRun)
						.where(isNotNull(tables.scriptRun.sandboxScriptId))
						.groupBy(tables.scriptRun.kind)
						.orderBy(tables.scriptRun.kind),
				),
			).toEqual([
				{ pinned: 1000, kind: "after-hook" },
				{ pinned: 1, kind: "workflow" },
			]);
			const plan = yield* (yield* ExecutedStatements).plan((statement) =>
				statement.startsWith('update "script_run"'),
			);
			expect(plan).not.toContain("Seq Scan");
			expect(plan.match(/(?<=Scan (?:using|on) )script_run_\w+/g)).toEqual([
				"script_run_artifact_retention_idx",
				"script_run_pkey",
			]);
		}),
	);
});
