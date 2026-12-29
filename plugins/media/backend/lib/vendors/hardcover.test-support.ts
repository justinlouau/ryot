import type { CoreSandboxHostMethodMap } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";

export const hardcoverTestConfig: CoreSandboxHostMethodMap["getPluginConfig"] = ({
	required: keys = [],
}) => Effect.succeed(Object.fromEntries(keys.map((key) => [key, "hardcover-key"])));
