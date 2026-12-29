import { expect } from "bun:test";

import { BunFileSystem } from "@effect/platform-bun";
import { validateGraphqlQueries } from "@ryot-io/plugin-backend-sdk/graphql-schema";
import { withLayer } from "@ryot-io/testing/effect-test";
import { Effect, FileSystem } from "effect";

import { anilistQueries } from "./anilist";

withLayer(BunFileSystem.layer).effect("AniList queries match the AniList schema snapshot", () =>
	Effect.gen(function* () {
		const sdl = yield* (yield* FileSystem.FileSystem).readFileString(
			new URL("./anilist.graphql", import.meta.url).pathname,
		);
		expect(validateGraphqlQueries(sdl, Object.values(anilistQueries))).toEqual([]);
	}),
);
