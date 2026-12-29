import { parseEnv } from "node:util";

import { BunCrypto, BunRuntime, BunServices } from "@effect/platform-bun";
import { createStorageBucket, localServerEnv } from "@ryot-io/testing/local-server";
import { portFrom } from "@ryot-io/testing/ports";
import { $ } from "bun";
import { Console, Effect, FileSystem, Layer, Path, Schedule, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpClient } from "effect/http";

import { currentCheckout, databaseUrl, developmentEnv } from "./checkout";
import { copyMainData, createDatabase, startServices } from "./services";

const Account = Schema.fromJsonString(
	Schema.Struct({ email: Schema.String, password: Schema.String }),
);
const DevelopmentState = Schema.fromJsonString(
	Schema.Struct({
		apiUrl: Schema.String,
		databaseUrl: Schema.String,
		frontendUrl: Schema.String,
		hasCopiedData: Schema.Boolean,
		adminAccessToken: Schema.String,
		account: Schema.optional(Account.to),
	}),
);

const isReady = (apiUrl: string) =>
	HttpClient.get(`${apiUrl}/system/health`).pipe(
		Effect.map(({ status }) => status === 200),
		Effect.orElseSucceed(() => false),
	);

const startServer = (cwd: string, env: Record<string, string | undefined>) =>
	Effect.acquireRelease(
		Effect.sync(() =>
			Bun.spawn(
				[
					process.execPath,
					"turbo",
					"run",
					"dev",
					"--env-mode=loose",
					"--filter=@ryot-io/server",
					"--filter=@ryot-io/kernel-client",
				],
				{
					cwd,
					stdin: "inherit",
					stdout: "inherit",
					stderr: "inherit",
					env: { ...process.env, ...env },
				},
			),
		),
		(server) =>
			Effect.promise(() => {
				server.kill();
				return server.exited;
			}),
	);

const seedLibrary = (cwd: string, state: typeof DevelopmentState.Type) =>
	Effect.promise(() =>
		$`${process.execPath} run --cwd e2e --silent seed`
			.cwd(cwd)
			.env({
				...process.env,
				E2E_API_URL: state.apiUrl,
				E2E_FRONTEND_URL: state.frontendUrl,
				E2E_ADMIN_ACCESS_TOKEN: state.adminAccessToken,
			})
			.text(),
	).pipe(Effect.flatMap(Schema.decodeEffect(Account)));

const program = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const random = yield* SecureRandom.SecureRandom;
	const checkout = yield* currentCheckout;
	const copyData = process.argv.includes("--copy-data");
	if (copyData && checkout.isMain) {
		return yield* Effect.die("--copy-data copies the main checkout's data into a worktree.");
	}

	const stateFile = path.join(checkout.root, "tmp/dev.json");
	const previous = (yield* fs.exists(stateFile))
		? yield* fs
				.readFileString(stateFile)
				.pipe(Effect.flatMap(Schema.decodeEffect(DevelopmentState)))
		: undefined;
	if (previous && (yield* isReady(previous.apiUrl))) {
		return yield* Console.log(`Ryot is already running at ${previous.frontendUrl}.`);
	}

	yield* startServices;
	yield* createStorageBucket(checkout.storage);
	const isNew = !checkout.isMain && (yield* createDatabase(checkout));
	if (copyData) {
		if (!isNew) {
			return yield* Effect.die("This worktree already has data. Run bun run dev:reset first.");
		}
		yield* Console.log("Copying the main checkout's database and files…");
		yield* copyMainData(checkout);
	}

	const [serverPort, clientPort] = checkout.isMain
		? [checkout.serverPort, checkout.clientPort]
		: yield* Effect.all([portFrom(checkout.serverPort), portFrom(checkout.clientPort)]);
	// The server encrypts stored secrets with this token, so it has to outlive a run, and copied data
	// needs the token of the main checkout.
	const tokenFile = path.join(checkout.main, ".git/ryot-admin-token");
	if (!(yield* fs.exists(tokenFile))) {
		yield* fs.writeFileString(tokenFile, yield* random.uuidV4(), { mode: 0o600 });
	}
	const mainEnvFile = path.join(checkout.main, "apps/server/.env");
	const env = developmentEnv(
		checkout,
		localServerEnv({
			port: serverPort,
			storage: checkout.storage,
			databaseUrl: databaseUrl(checkout.database),
			frontendUrl: `http://localhost:${clientPort}`,
			adminAccessToken: yield* fs.readFileString(tokenFile),
		}),
		(yield* fs.exists(mainEnvFile)) ? parseEnv(yield* fs.readFileString(mainEnvFile)) : {},
	);
	const account = isNew ? undefined : previous?.account;
	const hasCopiedData = copyData || (!isNew && previous?.hasCopiedData === true);
	const state = {
		account,
		hasCopiedData,
		databaseUrl: env.DATABASE_URL,
		frontendUrl: env.FRONTEND_URL,
		apiUrl: `http://localhost:${env.PORT}/api`,
		adminAccessToken: env.SERVER_ADMIN_ACCESS_TOKEN,
	};
	const saveState = (value: typeof DevelopmentState.Type) =>
		Schema.encodeEffect(DevelopmentState)(value).pipe(
			Effect.flatMap((json) => fs.writeFileString(stateFile, json)),
		);
	yield* fs.makeDirectory(path.dirname(stateFile), { recursive: true });
	yield* saveState(state);

	const server = yield* startServer(checkout.root, {
		...env,
		RYOT_DEV_CLIENT_PORT: String(clientPort),
	});
	const announceWhenReady = Effect.gen(function* () {
		yield* isReady(state.apiUrl).pipe(
			Effect.repeat({ until: (ready) => ready, schedule: Schedule.spaced("500 millis") }),
		);
		if (!checkout.isMain && !hasCopiedData && !account) {
			yield* saveState({ ...state, account: yield* seedLibrary(checkout.root, state) });
		}
		yield* Console.log(`\nRyot is ready at ${state.frontendUrl}. Details are in tmp/dev.json.\n`);
		return yield* Effect.never;
	});
	const exitCode = yield* Effect.raceFirst(
		Effect.promise(() => server.exited),
		announceWhenReady,
	);
	process.exitCode = exitCode;
	return undefined;
});

BunRuntime.runMain(
	Effect.scoped(program).pipe(
		Effect.provide(
			Layer.mergeAll(BunServices.layer, FetchHttpClient.layer, BunCrypto.layerSecureRandom),
		),
	),
);
