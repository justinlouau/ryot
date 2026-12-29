import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { manifestCatalogs } from "@ryot-io/contract/testing";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { assert } from "@ryot-io/testing/assert";
import { Effect, Layer } from "effect";

import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";

import { PluginSourceBuilder } from "../builds/builder";
import { revisionCompiledScripts } from "../packages/revision.test-support";
import { recordedAsBuilt } from "../source.test-support";

export const makeDraftBuilder = (label: string) => {
	const manifestEntry = "manifest/plugin.ts";
	const manifests = new Map<string, PluginManifest>();

	const sourceOf = (manifest: PluginManifest): PluginSourceTree => {
		const token = `manifest-${manifests.size}`;
		manifests.set(token, manifest);
		return { [manifestEntry]: new TextEncoder().encode(token) };
	};

	const builderLayer = Layer.mergeAll(
		Layer.mock(PluginSourceBuilder)({
			build: ({ tree }) => {
				const manifest = manifests.get(new TextDecoder().decode(tree[manifestEntry]));
				assert(manifest);
				return Effect.succeed({
					warnings: [],
					dependencySources: [],
					pluginPackage: recordedAsBuilt({
						manifest,
						compiledScripts: revisionCompiledScripts(manifest, "v1"),
						catalogs: manifestCatalogs(manifest, { "test.fixture": label }),
					}),
				});
			},
		}),
		Layer.mock(UploadIntentsService)({}),
		Layer.mock(ObjectStorageService)({}),
	);
	return { sourceOf, builderLayer };
};
