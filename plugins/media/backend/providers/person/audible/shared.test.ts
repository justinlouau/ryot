import { describe, expect } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import {
	httpSuccess,
	makeProviderTestHost,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";

const makeHost = makeProviderTestHost(provider.manifest);

describe("person.audible sandbox script", () => {
	it.effect("paginates the author list and drops entries without an asin or name", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				httpSuccess([
					{ asin: "a1", name: "First Author" },
					{ name: "", asin: "a2" },
					{ name: "No Asin" },
					{ asin: "a3", name: "Third Author" },
				]),
			);

			const result = yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 1, pageSize: 2, query: "author" },
				host,
			);
			expect(result.items).toEqual([{ externalId: "a1", title: "First Author" }]);
			expect(result.details).toEqual({ nextPage: 2, totalItems: 4 });
		}),
	);
});
