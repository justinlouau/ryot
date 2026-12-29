import { Layer } from "effect";

import { SandboxRepository } from "./repository";

export const makeSandboxRepositoryTestLayer = (
	overrides: Partial<SandboxRepository["Service"]> = {},
) => Layer.mock(SandboxRepository, overrides);
