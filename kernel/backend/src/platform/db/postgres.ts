import { PgClient } from "@effect/sql-pg";
import { Duration, Effect, Layer } from "effect";

import { AppConfig } from "#platform/config/service";

/**
 * Session defaults of every application connection. Reporting days are stored as UTC midnight and
 * RyotQL date literals resolve in the session zone, so the zone is UTC whatever the server's default.
 * JIT compiles generated statements at a cost they never repay and can exhaust a memory-limited
 * server, so it is off.
 */
export const sessionParameters = { jit: "off", timezone: "UTC" };

/**
 * Work holds a connection for one statement or one short transaction, never while a script runs, so
 * the pools do not grow with the number of scripts that run at once.
 */
export const databaseConnections = { application: 10, sandboxState: 4, sandboxDispatch: 4 };

export const PgClientLive = Layer.unwrap(
	Effect.map(AppConfig, (config) =>
		PgClient.layer({
			url: config.database.url,
			startupParameters: sessionParameters,
			maxConnections: databaseConnections.application,
			connectTimeout: Duration.millis(config.database.connectionTimeoutMs),
		}),
	),
);
