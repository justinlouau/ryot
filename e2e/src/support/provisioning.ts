import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { unknownToMessage } from "@ryot-io/contract/errors";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { useDockerContext } from "@ryot-io/testing/container-runtime";
import { createStorageBucket, localServerEnv } from "@ryot-io/testing/local-server";
import { startPostgresContainer, stopPostgresContainer } from "@ryot-io/testing/postgres-container";
import { stopTestProcess } from "@ryot-io/testing/process";
import { waitForHttpProcess } from "@ryot-io/testing/process-readiness";
import { acquireInChildScope } from "@ryot-io/testing/resource-scope";
import { Effect } from "effect";
import { GenericContainer, Wait } from "testcontainers";

import { apiProcessTarget } from "./harness-target";

export const startCoreTestInfrastructure = Effect.fn("startCoreTestInfrastructure")(
	function* (input: { bucketName: string; statementStats?: boolean }) {
		yield* Effect.sync(useDockerContext);
		const [postgres, storage] = yield* Effect.all(
			[
				Effect.acquireRelease(
					Effect.promise(() =>
						startPostgresContainer({ label: "e2e", statementStats: input.statementStats }),
					),
					(container) => Effect.promise(() => stopPostgresContainer(container)),
				),
				Effect.acquireRelease(
					Effect.promise(() =>
						new GenericContainer(
							"rustfs/rustfs@sha256:69bd3c4d8d79b74723bfd68c9fbd9085155d4d4b44a5a136d87502f3075cc68c",
						)
							.withExposedPorts(9000)
							.withWaitStrategy(Wait.forHttp("/health", 9000))
							.start(),
					),
					(container) => Effect.promise(() => container.stop()),
				),
			],
			{ concurrency: "unbounded" },
		);
		yield* Effect.logInfo(`PostgreSQL logs: ${postgres.logPath}`);
		const s3Endpoint = `http://${storage.getHost()}:${storage.getMappedPort(9000)}`;
		yield* createStorageBucket({ endpoint: s3Endpoint, bucket: input.bucketName });
		return { s3Endpoint, dbUrl: postgres.url };
	},
	acquireInChildScope,
);

export const harnessApiEnv = {
	SERVER_SMTP_USER: "",
	SERVER_SMTP_SERVER: "",
	SERVER_SMTP_PASSWORD: "",
	SERVER_OIDC_CLIENT_ID: "",
	SERVER_OIDC_ISSUER_URL: "",
	SERVER_OIDC_CLIENT_SECRET: "",
	SERVER_DISABLE_NOTIFICATIONS: "false",
	SERVER_SMTP_MAILBOX: "Ryot <no-reply@ryot.io>",
	SERVER_CLIENT_DIR: fileURLToPath(new URL("../../../kernel/client/dist", import.meta.url)),
};

export function buildApiEnv(input: {
	port: number;
	dbUrl: string;
	label: string;
	s3Endpoint: string;
	frontendUrl: string;
	s3BucketName: string;
	extraEnv?: Record<string, string | undefined>;
}): NodeJS.ProcessEnv {
	const safeLabel = input.label.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");
	const logFile =
		input.extraEnv?.SERVER_LOG_FILE ??
		`${tmpdir()}/ryot-e2e-${safeLabel}-${Date.now()}-${input.port}.log`;
	console.log(
		`[${input.label}] api logs -> ${logFile} (console: ${logFile}.stdout, ${logFile}.stderr)`,
	);

	return {
		// Show sources and sinks need these keys configured to be ready; tests resolve shows from fixtures.
		RYOT_PLUGIN__RYOT__MEDIA__TVDB_API_KEY: "e2e-placeholder",
		RYOT_PLUGIN__RYOT__MEDIA__TMDB_ACCESS_TOKEN: "e2e-placeholder",
		...process.env,
		...localServerEnv({
			port: input.port,
			databaseUrl: input.dbUrl,
			frontendUrl: input.frontendUrl,
			adminAccessToken: "test-admin-token",
			storage: { endpoint: input.s3Endpoint, bucket: input.s3BucketName },
		}),
		TZ: "Etc/GMT",
		NODE_ENV: "test",
		SERVER_LOG_LEVEL: "all",
		SERVER_LOG_FILE: logFile,
		SERVER_DEPLOYMENT: undefined,
		// The server runs from this checkout, so it runs the plugin archives built in it.
		RYOT_VERSION: WORKSPACE_VERSION,
		SERVER_EGRESS_ALLOWED_NETWORKS: "127.0.0.1/32",
		...input.extraEnv,
	};
}

const spawnApiProcess = (env: NodeJS.ProcessEnv, cwd: string) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const logFile = env.SERVER_LOG_FILE;
			return Bun.spawn(["bun", "run", "src/main.test-support.ts"], {
				env,
				cwd,
				stdin: "ignore",
				stdout: logFile ? Bun.file(`${logFile}.stdout`) : "ignore",
				stderr: logFile ? Bun.file(`${logFile}.stderr`) : "ignore",
			});
		}),
		(process) => stopTestProcess(process),
	).pipe(
		Effect.map((process) =>
			Object.assign(process, { target: { ...apiProcessTarget(env), serverPid: process.pid } }),
		),
	);

// Under memory pressure the kernel kills a server one file owns before the backend every file shares.
const preferForOutOfMemoryKill = (pid: number) =>
	process.platform === "linux"
		? Effect.tryPromise({
				catch: unknownToMessage,
				try: () => Bun.write(`/proc/${pid}/oom_score_adj`, "500"),
			}).pipe(Effect.ignore)
		: Effect.void;

export const startApiProcess = Effect.fn("startApiProcess")(function* (
	env: NodeJS.ProcessEnv,
	label: string,
	options: { readonly cwd?: string; readonly shared?: boolean } = {},
) {
	const apiProcess = yield* spawnApiProcess(env, options.cwd ?? "../apps/server");
	if (options.shared !== true) {
		yield* preferForOutOfMemoryKill(apiProcess.pid);
	}
	yield* waitForHttpProcess(`http://127.0.0.1:${env.PORT}/api/system/health`, label, apiProcess);
	return apiProcess;
});

export const waitForFrontend = (
	apiProcess: Pick<Bun.Subprocess, "exitCode">,
	frontendUrl: string,
) => waitForHttpProcess(frontendUrl, "E2E SPA", apiProcess);
