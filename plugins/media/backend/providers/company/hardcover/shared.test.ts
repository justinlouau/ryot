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

describe("company.hardcover sandbox script", () => {
	it.effect("emits each published book once, however many editions it has", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				graphqlTestResponse(hardcoverQueries.publisherDetails, {
					publishers_by_pk: {
						name: "Pub House",
						slug: "pub-house",
						editions: [
							{ book: { id: 42, title: "The Book" } },
							{ book: { id: 42, title: "The Book" } },
							{ book: { id: 43, title: null } },
						],
					},
				}),
			);
			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "200" },
				host,
			);
			expect(result.name).toBe("Pub House");
			expect(result.properties).toEqual({
				alternateNames: [],
				sourceUrl: "https://hardcover.app/publishers/pub-house",
			});
			expect(result.relatedEntityGroups).toEqual([
				{
					direction: "outgoing",
					synchronization: "additive",
					coverage: { status: "complete" },
					relationshipSchemaSlug: "company-to-book",
					entities: [
						{
							name: "The Book",
							externalId: "42",
							providerSlug: "book.hardcover",
							relationshipProperties: { roles: [], roleCodes: ["publisher"] },
						},
						{
							externalId: "43",
							name: "Loading...",
							providerSlug: "book.hardcover",
							relationshipProperties: { roles: [], roleCodes: ["publisher"] },
						},
					],
				},
			]);
		}),
	);
});
