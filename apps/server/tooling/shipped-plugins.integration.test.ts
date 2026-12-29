import {
	pluginLoadLayer,
	verifyPluginSandboxScriptsLoad,
} from "@ryot-io/kernel-backend/modules/scripts/plugin-load.test-support";
import { withLayer } from "@ryot-io/testing/effect-test";
import { Effect } from "effect";

import { readShippedPlugins } from "./shipped-plugins";

withLayer(pluginLoadLayer).live(
	"compiles and loads every shipped plugin's declared sandbox scripts",
	() =>
		readShippedPlugins.pipe(
			Effect.flatMap((plugins) =>
				Effect.forEach(plugins, ({ root }) => verifyPluginSandboxScriptsLoad(root), {
					discard: true,
				}),
			),
		),
);
