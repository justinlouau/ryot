import { expect, test } from "bun:test";

import { mergeTranslation, pendingKeys } from "./catalog";

const translatedEnglish = { "a.kept": "Kept", "a.changed": "Old", "a.removed": "Gone" };
const translation = { "a.changed": "Alt", "a.removed": "Weg", "a.kept": "Behalten" };
const english = {
	"a.new": "New",
	"a.changed": "Changed",
	"a.kept": { message: "Kept", description: "Explained later" },
};

test("text is due when it is new or its English changed, not when only its description did", () => {
	expect(pendingKeys({ english, translation, translatedEnglish })).toEqual(["a.new", "a.changed"]);
});

test("merging updates the due text and drops what English no longer has", () => {
	const merged = mergeTranslation({
		english,
		translation,
		added: { "a.new": "Neu", "a.changed": "Geändert" },
	});
	expect(merged).toEqual({ "a.new": "Neu", "a.kept": "Behalten", "a.changed": "Geändert" });
	expect(Object.keys(merged)).toEqual(Object.keys(english));
});
