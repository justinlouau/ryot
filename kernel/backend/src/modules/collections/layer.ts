import { Layer } from "effect";

import { ChangeSetsLive } from "#modules/changes/layer";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { RelationshipsRepository } from "#modules/relationships/repository";

import { CollectionsRepository } from "./repository";
import { CollectionsService } from "./service";

export const CollectionsServiceLive = CollectionsService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(CollectionsRepository.layer, DefinitionRepository.layer, ChangeSetsLive),
	),
);

export const CollectionOrderingDependencies = Layer.mergeAll(
	CollectionsRepository.layer,
	EntitiesRepository.layer,
	RelationshipsRepository.layer,
).pipe(Layer.provide(DefinitionRepository.layer));
