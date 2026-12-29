import { expect } from "bun:test";

import { BunFileSystem } from "@effect/platform-bun";
import { validateGraphqlQueries } from "@ryot-io/plugin-backend-sdk/graphql-schema";
import { withLayer } from "@ryot-io/testing/effect-test";
import { Effect, FileSystem } from "effect";

import { hardcoverQueries } from "./hardcover";

/** Text-matching operators the Hardcover API rejects although its schema declares them. */
const HARDCOVER_FORBIDDEN_INPUT_FIELDS = [
	"_like",
	"_nlike",
	"_ilike",
	"_nilike",
	"_regex",
	"_nregex",
	"_iregex",
	"_niregex",
	"_similar",
	"_nsimilar",
];

withLayer(BunFileSystem.layer).effect("Hardcover queries match the Hardcover schema snapshot", () =>
	Effect.gen(function* () {
		const sdl = yield* (yield* FileSystem.FileSystem).readFileString(
			new URL("./hardcover.graphql", import.meta.url).pathname,
		);
		expect(
			validateGraphqlQueries(sdl, Object.values(hardcoverQueries), {
				forbiddenInputFields: HARDCOVER_FORBIDDEN_INPUT_FIELDS,
			}),
		).toEqual([]);
	}),
);
