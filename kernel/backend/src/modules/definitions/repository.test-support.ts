import { Layer } from "effect";

import { DefinitionRepository } from "./repository";

export const makeDefinitionRepositoryTestLayer = (
	overrides: Partial<DefinitionRepository["Service"]> = {},
) => Layer.mock(DefinitionRepository, overrides);
