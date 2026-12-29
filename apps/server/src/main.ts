import { BunRuntime } from "@effect/platform-bun";
import { RuntimeServerLive } from "@ryot-io/kernel-backend/boot/layers";

import { server } from "./startup";

BunRuntime.runMain(server(RuntimeServerLive));
