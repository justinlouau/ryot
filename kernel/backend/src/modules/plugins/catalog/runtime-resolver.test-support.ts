import { Layer } from "effect";

import { PluginRuntimeResolver } from "./runtime-resolver";

export const makePluginRuntimeResolverTestLayer = (
	overrides: Partial<PluginRuntimeResolver["Service"]> = {},
) => Layer.mock(PluginRuntimeResolver, overrides);
