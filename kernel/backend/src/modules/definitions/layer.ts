import { Layer } from "effect";

import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";

import { EventSchemaReader } from "./event-schemas";
import { DefinitionRepository } from "./repository";

export const EventSchemaReaderLive = EventSchemaReader.layer.pipe(
	Layer.provide(PluginRuntimeResolverLive),
	Layer.provide(DefinitionRepository.layer),
);
