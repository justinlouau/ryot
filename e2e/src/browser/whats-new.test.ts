import { PublishedRelease } from "@ryot-io/contract/modules/release-notes/schemas";
import { Effect, FileSystem, Path, Schema } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { type Client, createAuthenticatedClient } from "~/fixtures/kernel/auth";
import { createImpersonationSession } from "~/fixtures/kernel/auth-impersonation";
import { getApiClient } from "~/fixtures/kernel/contract-client";
import { pollUntil } from "~/fixtures/kernel/polling";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { startIsolatedApiServer } from "~/support/isolated-harness";
import { startApiProcess } from "~/support/provisioning";

const release = (version: string): PublishedRelease => ({
	version,
	sections: [],
	date: "2026-12-01",
	intro: `Ryot ${version} is here.`,
});

/** The server's own directory with release notes a test can replace, as an upgrade does. */
const makeServerDirectory = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const server = path.resolve("../apps/server");
	const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-e2e-whats-new-" });
	const notesFile = "release-notes.json";
	for (const name of yield* fs.readDirectory(server)) {
		if (name !== notesFile) {
			yield* fs.symlink(path.join(server, name), path.join(cwd, name));
		}
	}
	const writeReleases = (versions: ReadonlyArray<string>) =>
		Schema.encodeEffect(Schema.fromJsonString(Schema.Array(PublishedRelease)))(
			versions.map(release),
		).pipe(Effect.flatMap((json) => fs.writeFileString(path.join(cwd, notesFile), json)));
	return { cwd, writeReleases };
});

const unseenVersions = (client: Client) =>
	client
		.call((api) => api.releaseNotes.unseen())
		.pipe(Effect.map(({ releases }) => releases.map(({ version }) => version)));

it.live("shows a release once to people who joined before it, whatever its date", () =>
	Effect.gen(function* () {
		const { cwd, writeReleases } = yield* makeServerDirectory;
		yield* writeReleases(["11.0.0"]);
		const server = yield* startIsolatedApiServer({ cwd, label: "Whats new" });
		const joined = yield* createAuthenticatedClient(server.target);
		expect(yield* unseenVersions(joined.client)).toEqual([]);
		const { userId } = yield* getApiClient(server.target).adminCall((api) =>
			api.instanceAdmin.provisionUser({
				payload: { name: "Provisioned", provider: "credential", email: "provisioned@example.com" },
			}),
		);
		const provisioned = yield* pollUntil(
			"the provisioned account to be ready",
			createImpersonationSession(userId, undefined, server.target).pipe(
				Effect.catchIf(
					(error) =>
						error._tag === "InstanceAdminRequestFailure" &&
						error.reason.code === "user-initializing",
					() => Effect.succeed(null),
				),
			),
		);
		expect(yield* unseenVersions(provisioned.client)).toEqual([]);

		yield* Effect.sync(() => server.apiProcess.kill("SIGTERM"));
		yield* Effect.promise(() => server.apiProcess.exited);
		yield* writeReleases(["11.1.0", "11.0.0"]);
		yield* startApiProcess(server.env, "Whats new upgraded", { cwd });

		expect(yield* unseenVersions(provisioned.client)).toEqual(["11.1.0"]);
		const late = yield* createAuthenticatedClient(server.target);
		expect(yield* unseenVersions(late.client)).toEqual([]);

		const browser = yield* Playwright.Browser;
		const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
		yield* signInThroughHostedOAuth(page, joined.email, joined.password, {
			frontendUrl: server.target.frontendUrl,
		});
		const dialog = page.getByRole("dialog", { name: "What's new" });
		yield* dialog.getByRole("heading", { name: "Version 11.1.0" }).waitFor();
		expect(yield* dialog.getByRole("heading", { name: "Version 11.0.0" }).count).toBe(0);
		const saved = page.use((native) => native.waitForResponse("**/api/release-notes/seen"));
		yield* Effect.all([saved, dialog.getByRole("button", { name: "Done" }).click()], {
			concurrency: "unbounded",
		});
		yield* dialog.waitFor({ state: "hidden" });

		yield* page.use((native) =>
			Promise.all([native.waitForResponse("**/api/release-notes/unseen"), native.reload()]),
		);
		yield* page.getByTestId("authenticated-shell").waitFor({ state: "visible" });
		expect(yield* dialog.count).toBe(0);
		expect(yield* unseenVersions(joined.client)).toEqual([]);
	}).pipe(PlaywrightSpawner.withBrowser),
);
