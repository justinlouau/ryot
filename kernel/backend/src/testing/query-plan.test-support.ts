import { PgClient } from "@effect/sql-pg";
import { assert } from "@ryot-io/testing/assert";
import { derivedFake } from "@ryot-io/testing/fakes";
import { Context, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";

type Matches = (statement: string) => boolean;

export class ExecutedStatements extends Context.Service<
	ExecutedStatements,
	{
		readonly plan: (matching: Matches) => Effect.Effect<string, unknown>;
		readonly analyze: (matching: Matches) => Effect.Effect<unknown, unknown>;
	}
>()("@ryot-io/kernel-backend/testing/query-plan.test-support/ExecutedStatements") {}

export const explainingDatabaseLayer = Layer.unwrap(
	Effect.gen(function* () {
		const client = yield* PgClient.PgClient;
		const statements: Array<{ statement: string; params: undefined | ReadonlyArray<unknown> }> = [];
		const unsafe = (statement: string, params?: ReadonlyArray<unknown>) => {
			statements.push({ params, statement });
			return client.unsafe(statement, params);
		};
		const session = yield* DatabaseSession.make.pipe(
			Effect.provideService(PgClient.PgClient, derivedFake(client, { unsafe })),
		);
		const explain = (matching: Matches, options: string) => {
			const executed = statements.findLast(({ statement }) => matching(statement));
			assert(executed);
			return client.unsafe<{ readonly "QUERY PLAN": unknown }>(
				`explain ${options} ${executed.statement}`,
				executed.params,
			);
		};
		return Layer.merge(
			Layer.succeed(DatabaseSession, session),
			Layer.succeed(ExecutedStatements, {
				analyze: (matching) =>
					Effect.map(
						explain(matching, "(analyze, format json)"),
						(rows) => rows[0]?.["QUERY PLAN"],
					),
				plan: (matching) =>
					Effect.map(explain(matching, "(format text)"), (rows) =>
						rows.map((row) => row["QUERY PLAN"]).join("\n"),
					),
			}),
		);
	}),
);
