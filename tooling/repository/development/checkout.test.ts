import { expect, test } from "bun:test";

import { localServerEnv } from "@ryot-io/testing/local-server";

import { databaseUrl, describeCheckout, developmentEnv } from "./checkout";

const main = "/code/ryot";
const mainEnv = {
	PORT: "9999",
	SERVER_SMTP_SERVER: "smtp.example.com",
	SERVER_ADMIN_ACCESS_TOKEN: "main-token",
	FILE_STORAGE_S3_BUCKET_NAME: "personal",
	RYOT_PLUGIN__RYOT__MEDIA__TMDB_ACCESS_TOKEN: "tmdb",
	DATABASE_URL: "postgresql://db.example.com/personal",
};

const envFor = (root: string) => {
	const checkout = describeCheckout({ main, root });
	return developmentEnv(
		checkout,
		localServerEnv({
			port: checkout.serverPort,
			storage: checkout.storage,
			adminAccessToken: "token",
			frontendUrl: "http://localhost:1",
			databaseUrl: databaseUrl(checkout.database),
		}),
		mainEnv,
	);
};

test("a worktree takes provider keys and the admin token but never the main checkout's data or mail server", () => {
	const env = envFor("/code/ryot-fix");
	expect(env).toMatchObject({
		SERVER_DISABLE_NOTIFICATIONS: "true",
		SERVER_ADMIN_ACCESS_TOKEN: "main-token",
		RYOT_PLUGIN__RYOT__MEDIA__TMDB_ACCESS_TOKEN: "tmdb",
	});
	expect(env.DATABASE_URL).toContain("localhost:5432/ryot_ryot_fix_");
	expect(env.FILE_STORAGE_S3_BUCKET_NAME).toStartWith("ryot-ryot-fix-");
	expect(env.PORT).not.toBe(mainEnv.PORT);
	expect(env).not.toHaveProperty("SERVER_SMTP_SERVER");
});

test("the main checkout's file replaces the defaults", () => {
	expect(envFor(main)).toMatchObject(mainEnv);
});

test("worktrees with the same folder name keep separate data and valid names", () => {
	const names = ["/a/Fix: Très long name that goes on and on and on for ever", "/b/fix"].map(
		(root) => describeCheckout({ main, root }),
	);
	const twin = describeCheckout({ main, root: "/c/fix" });
	expect(twin.database).not.toBe(names[1]?.database);
	for (const { storage, database } of [...names, twin]) {
		expect(database).toMatch(/^[a-z0-9_]{1,63}$/);
		expect(storage.bucket).toMatch(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/);
	}
});
