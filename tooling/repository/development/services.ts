import { $, SQL } from "bun";
import { Effect, Schema } from "effect";

import { type Checkout, databaseUrl } from "./checkout";

const composeFile = Bun.fileURLToPath(
	new URL("../../../infrastructure/development/docker-compose.yml", import.meta.url),
);
const compose = ["docker", "compose", "-f", composeFile];

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

const storageCommand = (...args: ReadonlyArray<string>) =>
	Effect.promise(() =>
		$`${compose} run --rm --no-deps -T --entrypoint aws ryot-s3-init --endpoint-url http://ryot-s3:9000 s3 ${args}`.quiet(),
	);

export const startServices = Effect.promise(() =>
	$`${compose} up --detach --wait --wait-timeout 120 ryot-db ryot-s3`.quiet(),
);

export const connectDatabase = Effect.acquireRelease(
	Effect.sync(() => new SQL(databaseUrl("postgres"), { max: 1 })),
	(sql) => Effect.promise(() => sql.close()),
);

const WorktreeDatabases = Schema.Array(Schema.Struct({ name: Schema.String, root: Schema.String }));

export const worktreeDatabases = (sql: SQL) =>
	Effect.promise(
		(): Promise<unknown> => sql`
			select datname as name, shobj_description(oid, 'pg_database') as root
			from pg_database
			where datname like 'ryot\\_%' and shobj_description(oid, 'pg_database') like '/%'`,
	).pipe(Effect.flatMap(Schema.decodeUnknownEffect(WorktreeDatabases)));

/** Returns whether the database is new. Its comment records the checkout that owns it. */
export const createDatabase = (checkout: Checkout) =>
	Effect.scoped(
		Effect.gen(function* () {
			const sql = yield* connectDatabase;
			const existing = yield* worktreeDatabases(sql);
			if (existing.some(({ name }) => name === checkout.database)) {
				return false;
			}
			yield* Effect.promise(() => sql.unsafe(`create database ${checkout.database}`));
			yield* Effect.promise(() =>
				sql.unsafe(`comment on database ${checkout.database} is ${literal(checkout.root)}`),
			);
			return true;
		}),
	);

export const copyMainData = (checkout: Checkout) => {
	const copy = `pg_dump -Fc -U postgres postgres | pg_restore --exit-on-error --no-owner --no-privileges -U postgres -d ${checkout.database}`;
	return Effect.promise(() => $`${compose} exec -T ryot-db bash -o pipefail -c ${copy}`).pipe(
		Effect.andThen(storageCommand("sync", "s3://ryot", `s3://${checkout.storage.bucket}`)),
	);
};

export const dropWorktreeData = (sql: SQL, database: string) =>
	storageCommand("rb", "--force", `s3://${database.replaceAll("_", "-")}`).pipe(
		Effect.andThen(Effect.promise(() => sql.unsafe(`drop database ${database} with (force)`))),
	);
