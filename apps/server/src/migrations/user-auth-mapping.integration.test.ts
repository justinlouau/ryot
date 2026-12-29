import { expect } from "bun:test";

import { UTC } from "@ryot-io/contract/schema/time-zone";
import { isolatedDatabaseLayer } from "@ryot-io/kernel-backend/testing/isolated-database";
import { withLayer } from "@ryot-io/testing/effect-test";
import { Effect } from "effect";

import { withReservedConnection } from "./shared";
import { buildLegacyUserAuthMigrationSql } from "./user-auth-mapping";

withLayer(() => isolatedDatabaseLayer("legacy_user_auth")).effect(
	"keeps disabled users awaiting password setup and rejects enabled users without a sign-in method",
	() =>
		withReservedConnection((db) =>
			Effect.gen(function* () {
				yield* db.executeRaw(
					`DO $$ BEGIN
					CREATE TABLE "old_user" (
						id text PRIMARY KEY, name text NOT NULL, is_disabled boolean NOT NULL,
						password text, oidc_issuer_id text, preferences jsonb DEFAULT '{}',
						created_on timestamptz DEFAULT now(), last_login_on timestamptz
					);
					CREATE TABLE "collection" (user_id text REFERENCES "old_user"(id) ON DELETE CASCADE);
					INSERT INTO "old_user" (id,name,is_disabled,password,oidc_issuer_id) VALUES
						('active-id','reader',false,NULL,NULL),
						('pending','pending@example.test',true,NULL,' '),
						('password','password',true,'hash',NULL),
						('oidc','user@example.test',true,NULL,'subject');
					INSERT INTO "collection" SELECT id FROM "old_user";
					END $$`,
					[],
				);
				const migrate = withReservedConnection((migration) =>
					migration.executeRaw(buildLegacyUserAuthMigrationSql(UTC), []),
				);
				const failure = yield* Effect.flip(migrate);
				expect(failure.code).toBe("P0001");
				expect(failure.message).toContain("active-id");
				yield* db.executeRaw(`UPDATE "old_user" SET password='hash' WHERE id='active-id'`, []);
				yield* migrate;
				yield* migrate;
				expect(
					yield* db.execute(
						`SELECT u.id,u.email,u.disabled_at IS NOT NULL AS disabled,a.provider_id
					FROM "user" u LEFT JOIN "account" a ON a.user_id=u.id ORDER BY u.id`,
						[],
						undefined,
					),
				).toEqual([
					{ id: "active-id", disabled: false, provider_id: null, email: "reader@ryot.local" },
					{ id: "oidc", disabled: true, provider_id: "oidc", email: "user@example.test" },
					{ id: "password", disabled: true, provider_id: null, email: "password@ryot.local" },
					{ id: "pending", disabled: true, provider_id: null, email: "pending@example.test" },
				]);
				expect(
					yield* db.execute(
						`SELECT user_id FROM "collection" WHERE user_id='pending'`,
						[],
						undefined,
					),
				).toEqual([{ user_id: "pending" }]);
			}),
		),
);
