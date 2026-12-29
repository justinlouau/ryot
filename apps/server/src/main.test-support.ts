import { BunRuntime } from "@effect/platform-bun";
import { TestSupportRuntimeServerLive } from "@ryot-io/kernel-backend/boot/test-support";
import { HostResources } from "@ryot-io/kernel-backend/platform/config/host-resources";
import { Effect } from "effect";

import { server } from "./startup";

// Test files start several servers on one machine, so each plans ten sandbox slots, not all of it.
BunRuntime.runMain(
	server(TestSupportRuntimeServerLive).pipe(
		Effect.provideService(HostResources, { processors: 4, memoryBytes: 4032 * 1024 * 1024 }),
	),
);
