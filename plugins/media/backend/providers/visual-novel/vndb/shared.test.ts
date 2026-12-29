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
describe("visual-novel.vndb sandbox script", () => {
	it.effect("keeps VNDB spoilers concealed and resolves BBCode links", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				httpSuccess({
					results: [
						{
							id: "v17",
							title: "Mystery",
							description:
								"[b]Story[/b] [spoiler]hidden [i]ending[/i][/spoiler] [url=/v4]related[/url]",
						},
					],
				}),
			);
			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "v17" },
				host,
			);
			expect(result.properties).toMatchObject({
				description: "**Story** :spoiler[hidden *ending*] [related](https://vndb.org/v4)",
			});
		}),
	);
	it.effect("maps VN search hits and drops entries missing an id or title", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) => {
				const requestUrl = new URL(url);
				expect(requestUrl.host).toBe("api.vndb.org");
				expect(requestUrl.pathname).toBe("/kana/vn");
				return httpSuccess({
					count: 3,
					more: true,
					results: [
						{
							id: "v17",
							title: "Ever17",
							released: "2002-08-29",
							image: { url: "https://i/17.jpg" },
						},
						{ id: "v18", title: "Partial", released: "2005" },
						{ id: "v19", title: "" },
						{ title: "No Id" },
					],
				});
			});
			const result = yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 1, pageSize: 20, query: "ever" },
				host,
			);
			expect(result.items).toEqual([
				{ title: "Ever17", metadata: [2002], externalId: "v17", imageUrl: "https://i/17.jpg" },
				{ title: "Partial", metadata: [2005], externalId: "v18" },
			]);
			expect(result.details).toEqual({ nextPage: 2, totalItems: 3 });
		}),
	);
	it.effect("deduplicates developer credits and screenshots", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				httpSuccess({
					results: [
						{
							id: "v17",
							title: "Ever17",
							developers: [
								{ id: "p1", name: "KID" },
								{ id: "p1", name: "KID" },
								{ id: "p2", name: "" },
							],
							screenshots: [
								{ url: "https://i/shot1.jpg" },
								{ url: "https://i/shot1.jpg" },
								{ url: "https://i/shot2.jpg" },
							],
						},
					],
				}),
			);
			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "v17" },
				host,
			);
			expect(
				result.relatedEntityGroups?.find(
					({ relationshipSchemaSlug }) => relationshipSchemaSlug === "person-to-visual-novel",
				),
			).toEqual({
				direction: "incoming",
				synchronization: "authoritative",
				coverage: { status: "complete" },
				relationshipSchemaSlug: "person-to-visual-novel",
				entities: [
					{
						name: "KID",
						externalId: "p1",
						providerSlug: "person.vndb",
						relationshipProperties: { roles: [], roleCodes: ["developer"] },
					},
				],
			});
			expect(result.assets).toMatchObject([
				{ type: "remote", purpose: "screenshot", url: "https://i/shot1.jpg" },
				{ type: "remote", purpose: "screenshot", url: "https://i/shot2.jpg" },
			]);
		}),
	);
});
