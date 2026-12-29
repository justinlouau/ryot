import { defineRelations } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

import * as schema from "../drizzle/schema.server";
import { fromPromise } from "./effect.server";

export const websiteDatabase = (url: string, logger = false) =>
	drizzle(url, { logger, relations: defineRelations(schema) });
export type Database = ReturnType<typeof websiteDatabase>;

export const runMigrations = (db: Database) =>
	fromPromise(() => migrate(db, { migrationsFolder: "app/drizzle/migrations" }));
