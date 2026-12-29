import { expect } from "bun:test";

import { catalogRegistry } from "@ryot-io/i18n/catalog";
import { format } from "@ryot-io/i18n/format";
import { KERNEL_NAMESPACE, unavailableMessage } from "@ryot-io/i18n/message";
import { it } from "@ryot-io/testing/effect-test";
import { Effect } from "effect";

import { kernelLocales, loadKernelCatalog } from "../dist/catalog";
import { kernelMessage } from "./message";

it.effect("loads all shipped catalogs and renders the typed message with its argument", () =>
	Effect.gen(function* () {
		const loaded = yield* Effect.forEach(kernelLocales, (locale) =>
			Effect.map(loadKernelCatalog(locale), (catalog) => ({
				locale,
				catalog,
				namespace: KERNEL_NAMESPACE,
			})),
		);
		const registry = catalogRegistry(loaded);
		const catalogs = registry.get(KERNEL_NAMESPACE);
		const keys = Object.keys(catalogs?.get("en") ?? {});
		expect(keys).toContain(unavailableMessage.key);
		for (const locale of kernelLocales) {
			const translated = Object.keys(catalogs?.get(locale) ?? {});
			expect(translated).toContain(unavailableMessage.key);
			expect(translated.filter((key) => !keys.includes(key))).toEqual([]);
		}

		const message = kernelMessage("settings.preferences.week-start.default", { day: "Monday" });
		expect<string>(format(registry, "en", message)).toBe("Language default (Monday)");
		expect<string>(format(registry, "en-XA", message)).toMatch(/^\[.+\(Monday\)\]$/);
	}),
);
