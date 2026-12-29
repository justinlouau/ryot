import { expect } from "bun:test";

import { PgClient } from "@effect/sql-pg";
import { withLayer } from "@ryot-io/testing/effect-test";
import { Effect, Layer, Redacted } from "effect";

import { testDatabaseUrl } from "#testing/database";
import { makeAppConfigLayer } from "#testing/effect";

import { PgClientLive } from "./postgres";

const configLayer = Layer.unwrap(
	Effect.map(testDatabaseUrl, (url) =>
		makeAppConfigLayer({ database: { url: Redacted.make(url) } }),
	),
);

withLayer(() => PgClientLive.pipe(Layer.provide(configLayer))).effect(
	"opens every application connection in UTC with JIT off",
	() =>
		Effect.gen(function* () {
			const client = yield* PgClient.PgClient;
			const settings = yield* Effect.all(
				Array.from({ length: 3 }, () =>
					client.unsafe(
						`select current_setting('TimeZone') as "timeZone", current_setting('jit') as jit`,
					),
				),
				{ concurrency: "unbounded" },
			);
			expect(settings.flat()).toEqual(
				Array.from({ length: 3 }, () => ({ jit: "off", timeZone: "UTC" })),
			);
		}),
);
