import { describe, expect } from "bun:test";

import { it } from "@ryot-io/testing/effect-test";

import { record, scopeSources, settings, t } from "./fixtures.test-support";
import { libraryViews } from "./views";

describe("library views", () => {
	it("keeps the views whose settings can be read and have a search", () => {
		const found = libraryViews(
			[
				record("keep"),
				record("no-search", { settings: { ...settings, controls: {} } }),
				record("broken", { settings: { nope: true } }),
			],
			t,
			scopeSources,
		);

		expect(found.map(({ id }) => id)).toEqual(["keep"]);
		expect(found[0]?.href).toBe("/v/k/keep");
	});
});
