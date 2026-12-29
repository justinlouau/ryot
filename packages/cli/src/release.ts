import { Effect, FileSystem, Path, Schema } from "effect";

import { BuildError } from "./diagnostics";

const CliPackageJson = Schema.Struct({ version: Schema.String });

/** The Ryot release an archive records is the version of the installed CLI that built it. */
export const readCliRelease = Effect.fn("readCliRelease")(function* () {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const source = yield* fs.readFileString(
		yield* path.fromFileUrl(new URL("../package.json", import.meta.url)),
	);
	const { version } = yield* Schema.decodeEffect(Schema.fromJsonString(CliPackageJson))(
		source,
	).pipe(
		Effect.mapError(
			(error) => new BuildError({ message: `Invalid CLI package.json: ${String(error)}` }),
		),
	);
	return version;
});
