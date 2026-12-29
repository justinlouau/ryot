import { BunCrypto } from "@effect/platform-bun";
import { layer } from "@ryot-io/testing/effect-test";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";

export const websiteTest = layer(Layer.merge(FetchHttpClient.layer, BunCrypto.layerSecureRandom), {
	excludeTestServices: true,
});
