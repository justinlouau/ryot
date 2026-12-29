import type { SandboxRunError } from "@ryot-io/contract/errors";
import { EntityEnrichmentRefused } from "@ryot-io/contract/modules/entities/schemas";
import { Effect } from "effect";

export const refuseFullBacklog = (error: SandboxRunError) =>
	error.kind === "resource-unavailable" && error.data?.code === "execution-limit"
		? Effect.fail(new EntityEnrichmentRefused({ reason: { code: "backlog-full" } }))
		: Effect.die(error);
