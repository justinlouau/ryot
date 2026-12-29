import type { PluginScript } from "@ryot-io/contract/modules/plugins/manifest/scripts";

export type PluginScriptMetadata = PluginScript extends infer Script
	? Script extends { readonly entry: string }
		? Omit<Script, "entry">
		: never
	: never;

export const declaredScriptMetadata = (script: PluginScript): PluginScriptMetadata => {
	const { entry: _entry, ...metadata } = script;
	for (const [key, value] of Object.entries(metadata)) {
		if (value === undefined) {
			Reflect.deleteProperty(metadata, key);
		}
	}
	return metadata;
};
