import { afterEach, expect } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import { execution, hostSuccess } from "../../tests/backend/automations/automation-test-utils";
import { mediaFilesystem, mediaStageInput, resetMediaFilesystem } from "./ingestion.test-support";
import { traktProfileName } from "./trakt";
import trakt from "./trakt.sandbox";

afterEach(resetMediaFilesystem);

it.live.each([
	["trakt-private", { mode: "user", username: "alice" }, 401],
	["trakt-private", { mode: "user", username: "alice" }, 403, { "x-private-user": "true" }],
	["trakt-refused", { mode: "user", username: "alice" }, 403],
	["trakt-missing", { mode: "user", username: "nobody" }, 404],
	["trakt-list-url", { mode: "list", url: "https://trakt.tv/users/alice" }, 200],
] as const)("stops with %s", ([reason, settings, status, headers]) =>
	Effect.gen(function* () {
		mediaFilesystem({});
		const host = defineSandboxTestHost(trakt.manifest, {
			getPluginConfig: () => hostSuccess({ traktClientId: "client" }),
			httpCall: () =>
				Effect.fail({
					message: `HTTP ${status}`,
					data: { status, body: "", headers: headers ?? {} },
				}),
		});
		const error = yield* Effect.flip(
			runSandboxTestScript(trakt, mediaStageInput({ settings }), host, execution),
		);
		expect(error).toMatchObject({ reason: { key: `import-failure.${reason}` } });
	}),
);

it.effect.each([
	"alice",
	" @alice ",
	"https://trakt.tv/users/alice",
	"app.trakt.tv/users/alice/history",
])("reads the profile name in %s", (value) =>
	Effect.sync(() => expect(traktProfileName(value)).toBe("alice")),
);
