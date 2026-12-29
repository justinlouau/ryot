---
name: translate
description: Brings every translation of Ryot's text up to date with English - translates new text and text whose English changed. Use before a release, or when asked to translate the app or update its languages. Never use it during feature work, which writes English only.
---

# Translate

`bun run translations` compares each English catalog with the version its translations were made from. It prints what is due and writes it to `tmp/translations/<catalog>/work.json`: the English text, its description, the English it replaces and the current translations.

## Steps

1. Run `bun run translations`. If nothing is due, stop.
2. For each catalog, write `<locale>.json` next to its `work.json` for every locale listed under `current`: `{ "<key>": "<translation>" }` with every key of `work.json`. Finish one language before starting the next, so its wording stays consistent.
3. Run `bun run translations apply`. It refuses missing keys and changed placeholders, updates the catalogs and records the English they now match.
4. If the extension's description in `apps/browser-extension/public/_locales/en/messages.json` changed, update that file for each language too.
5. Run `bun run fix`, then `check` for the changed packages.
6. With the `verify` skill, open the most changed screens in German and in Simplified Chinese at phone width, and look for cut-off or overlapping text.

## Wording

- Search the language's catalog for a term before translating it, and use the same word and the same form of address.
- When `englishBefore` differs only in spelling or style, keep the current translation.
- Translate what the person can do, not the English word order. Labels and buttons stay about as short as in English.
- Keep `{placeholders}`, `select` codes and `#` exactly. Use the plural categories the language needs, not the English ones.
- Leave product names, plugin names and provider names alone.

Report how many texts changed per language, and any English text that was unclear.
