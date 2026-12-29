import { Schema } from "effect";

const Entry = Schema.Union([
	Schema.String,
	Schema.StructWithRest(
		Schema.Struct({ message: Schema.String, description: Schema.optionalKey(Schema.String) }),
		[Schema.Record(Schema.String, Schema.Unknown)],
	),
]);
export const Catalog = Schema.fromJsonString(Schema.Record(Schema.String, Entry));
type Catalog = typeof Catalog.Type;

export const textOf = (entry: undefined | Catalog[string]) =>
	typeof entry === "object" ? entry.message : entry;

/** Keys without a translation, or whose English changed after the last translation. */
export const pendingKeys = (input: {
	readonly english: Catalog;
	readonly translation: Catalog;
	readonly translatedEnglish: Catalog;
}) =>
	Object.keys(input.english).filter(
		(key) =>
			input.translation[key] === undefined ||
			textOf(input.english[key]) !== textOf(input.translatedEnglish[key]),
	);

/** The translation in English key order, without keys English no longer has. */
export const mergeTranslation = (input: {
	readonly english: Catalog;
	readonly translation: Catalog;
	readonly added: Readonly<Record<string, string>>;
}): Catalog =>
	Object.fromEntries(
		Object.keys(input.english).flatMap((key) => {
			const current = input.translation[key];
			const message = input.added[key] ?? textOf(current);
			return message === undefined
				? []
				: [[key, typeof current === "object" ? { ...current, message } : message]];
		}),
	);
