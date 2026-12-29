import { expect } from "bun:test";

import { withLayer } from "@ryot-io/testing/effect-test";
import { slugify } from "@ryot-io/ts-utils/slug";
import { sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { testPgClientLayer } from "#testing/database";

import { DatabaseSession } from "./db/session";
import { slugSql } from "./slug";

const inputs = [
	"Café & Co",
	"  Hello_World  ",
	"--Already--slugged--",
	"Tabs\tand\nnewlines",
	"ÄÖÜ 2024 Review!",
	"___",
];

withLayer(() =>
	Layer.effect(DatabaseSession, DatabaseSession.make).pipe(Layer.provide(testPgClientLayer())),
).effect("normalizes names in SQL exactly as slugify does", () =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		for (const input of inputs) {
			const { rows } = yield* session.run((db) =>
				db.execute<{ readonly slug: string }>(sql`select ${slugSql(sql`${input}::text`)} as slug`),
			);
			expect(rows).toEqual([{ slug: slugify(input) }]);
		}
	}),
);
