import { BunRuntime, BunServices } from "@effect/platform-bun";
import { formatCatalogDiagnostic } from "@ryot-io/i18n/catalog";
import { validateCatalogSources } from "@ryot-io/i18n/compiler/validate";
import { $ } from "bun";
import { Console, Effect, FileSystem, Path, Schema } from "effect";

import { Catalog, mergeTranslation, pendingKeys, textOf } from "./catalog";

const root = Bun.fileURLToPath(new URL("../../../", import.meta.url));

/** The Git blob of each English catalog as it was when its translations were last brought up to date. */
const translatedFile = Bun.fileURLToPath(new URL("./translated.json", import.meta.url));
const TextByKey = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const FormattedJson = Schema.fromJsonString(Schema.Unknown, { space: "\t" });

const readCatalog = Effect.fn(function* (file: string) {
	const fs = yield* FileSystem.FileSystem;
	return yield* Schema.decodeEffect(Catalog)(yield* fs.readFileString(file));
});

const writeJson = Effect.fn(function* (file: string, value: unknown) {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	yield* fs.makeDirectory(path.dirname(file), { recursive: true });
	yield* fs.writeFileString(file, `${yield* Schema.encodeEffect(FormattedJson)(value)}\n`);
});

const loadCatalogs = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const translated = yield* Schema.decodeEffect(TextByKey)(
		yield* fs.readFileString(translatedFile),
	);
	return yield* Effect.forEach(Object.entries(translated), ([directory, blob]) =>
		Effect.gen(function* () {
			const absolute = path.join(root, directory);
			const english = yield* readCatalog(path.join(absolute, "en.json"));
			const translatedEnglish = yield* Effect.tryPromise(() =>
				$`git cat-file blob ${blob}`.cwd(root).quiet().text(),
			).pipe(Effect.flatMap(Schema.decodeEffect(Catalog)));
			const files = (yield* fs.readDirectory(absolute)).filter(
				(name) => name.endsWith(".json") && name !== "en.json",
			);
			const locales = yield* Effect.forEach(files, (name) =>
				readCatalog(path.join(absolute, name)).pipe(
					Effect.map((translation) => ({
						translation,
						locale: name.slice(0, -".json".length),
						pending: pendingKeys({ english, translation, translatedEnglish }),
					})),
				),
			);
			return { english, locales, absolute, directory, translatedEnglish };
		}),
	);
});

const workDirectory = (directory: string) =>
	`${root}tmp/translations/${directory.replaceAll("/", "-")}`;

const pendingIn = ({
	english,
	locales,
}: Pick<Effect.Success<typeof loadCatalogs>[number], "english" | "locales">) =>
	Object.keys(english).filter((key) => locales.some(({ pending }) => pending.includes(key)));

/** What is wrong with translations, apart from English itself. */
const problemsIn = Effect.fn(function* (
	directory: string,
	english: typeof Catalog.Type,
	translations: ReadonlyArray<{ readonly locale: string; readonly catalog: typeof Catalog.Type }>,
) {
	const sources = yield* Effect.forEach(
		[{ locale: "en", catalog: english }, ...translations],
		({ locale, catalog }) =>
			Schema.encodeEffect(Catalog)(catalog).pipe(
				Effect.map((content) => ({ locale, content, path: `${directory}/${locale}.json` })),
			),
	);
	return validateCatalogSources(sources)
		.diagnostics.filter(({ file }) => !file?.endsWith("/en.json"))
		.map(formatCatalogDiagnostic);
});

const check = Effect.gen(function* () {
	const catalogs = yield* loadCatalogs;
	const due = catalogs.flatMap((catalog) =>
		pendingIn(catalog).map((key) => `${catalog.directory}: ${key}`),
	);
	if (due.length > 0) {
		return yield* Effect.die(
			`Update these translations with the translate skill:\n${due.join("\n")}`,
		);
	}
	const problems = yield* Effect.forEach(catalogs, ({ english, locales, directory }) =>
		problemsIn(
			directory,
			english,
			locales.map(({ locale, translation }) => ({
				locale,
				catalog: mergeTranslation({ english, added: {}, translation }),
			})),
		),
	);
	if (problems.flat().length > 0) {
		return yield* Effect.die(problems.flat().join("\n"));
	}
	return yield* Console.log("Every catalog is translated.");
});

const list = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	yield* fs.remove(`${root}tmp/translations`, { force: true, recursive: true });
	for (const { english, locales, directory, translatedEnglish } of yield* loadCatalogs) {
		const keys = pendingIn({ english, locales });
		yield* Console.log(`${directory}: ${keys.length} to translate`);
		if (keys.length > 0) {
			const work = keys.map((key) => {
				const entry = english[key];
				const before = textOf(translatedEnglish[key]);
				return [
					key,
					{
						english: textOf(entry),
						englishBefore: before === textOf(entry) ? undefined : before,
						description: typeof entry === "object" ? entry.description : undefined,
						current: Object.fromEntries(
							locales.map(({ locale, translation }) => [locale, textOf(translation[key]) ?? null]),
						),
					},
				] as const;
			});
			yield* writeJson(`${workDirectory(directory)}/work.json`, Object.fromEntries(work));
		}
	}
});

const apply = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const translated: Record<string, string> = {};
	for (const { english, locales, absolute, directory } of yield* loadCatalogs) {
		const merged = yield* Effect.forEach(locales, ({ locale, pending, translation }) =>
			Effect.gen(function* () {
				const file = `${workDirectory(directory)}/${locale}.json`;
				const added =
					pending.length === 0
						? {}
						: yield* Schema.decodeEffect(TextByKey)(yield* fs.readFileString(file));
				const missing = pending.filter((key) => added[key] === undefined);
				if (missing.length > 0) {
					return yield* Effect.die(`${file} lacks ${missing.join(", ")}`);
				}
				return { locale, catalog: mergeTranslation({ added, english, translation }) };
			}),
		);
		const problems = yield* problemsIn(directory, english, merged);
		if (problems.length > 0) {
			return yield* Effect.die(problems.join("\n"));
		}
		yield* Effect.forEach(merged, ({ locale, catalog }) =>
			writeJson(path.join(absolute, `${locale}.json`), catalog),
		);
		const blob = yield* Effect.promise(() =>
			$`git hash-object ${path.join(absolute, "en.json")}`.cwd(root).text(),
		);
		translated[directory] = blob.trim();
	}
	yield* writeJson(translatedFile, translated);
	return yield* Console.log("Every catalog is translated.");
});

const commands = new Map<string | undefined, typeof list>([
	["apply", apply],
	["check", check],
	[undefined, list],
]);

BunRuntime.runMain(
	(commands.get(process.argv[2]) ?? Effect.die("Usage: bun run translations [apply | check]")).pipe(
		Effect.provide(BunServices.layer),
	),
);
