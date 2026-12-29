import { describe, expect } from "bun:test";

import { graphqlTestResponse } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import {
	makeProviderTestHost,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import { hardcoverQueries } from "../../../lib/vendors/hardcover";
import { hardcoverTestConfig } from "../../../lib/vendors/hardcover.test-support";
import provider from "./provider.sandbox";

const makeHost = makeProviderTestHost(provider.manifest, { getPluginConfig: hardcoverTestConfig });

describe("book-group.hardcover sandbox script", () => {
	it.effect("emits ordered book members preserving original positions", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				graphqlTestResponse(hardcoverQueries.seriesDetails, {
					series_by_pk: {
						books_count: 2,
						slug: "the-series",
						name: "The Series",
						description: "Series description.",
						book_series: [
							{ book: { id: 1, title: "First" } },
							{ book: null },
							{ book: { id: 3, title: "Third" } },
						],
					},
				}),
			);
			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "100" },
				host,
			);
			expect(result.name).toBe("The Series");
			expect(result.properties).toEqual({
				parts: 2,
				description: "Series description.",
				sourceUrl: "https://hardcover.app/series/the-series",
			});
			expect(result.relatedEntityGroups).toEqual([
				{
					direction: "outgoing",
					synchronization: "authoritative",
					coverage: { status: "complete" },
					relationshipSchemaSlug: "book-group-to-book",
					entities: [
						{
							name: "First",
							externalId: "1",
							providerSlug: "book.hardcover",
							relationshipProperties: { order: 1 },
						},
						{
							name: "Third",
							externalId: "3",
							providerSlug: "book.hardcover",
							relationshipProperties: { order: 3 },
						},
					],
				},
			]);
		}),
	);
});
