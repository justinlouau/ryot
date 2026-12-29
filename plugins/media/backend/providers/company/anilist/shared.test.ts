import { describe, expect } from "bun:test";

import { graphqlTestRequest, graphqlTestResponse } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";
import { objectContaining } from "@ryot-io/testing/matchers";

import {
	completeAdditiveGroup,
	makeProviderTestHost,
	makeRelatedPage,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import { anilistQueries } from "../../../lib/vendors/anilist";
import { anilistMediaReference } from "../../../lib/vendors/anilist.test-support";
import provider from "./provider.sandbox";

const makeHost = makeProviderTestHost(provider.manifest);

type StudioMedia = NonNullable<
	NonNullable<typeof anilistQueries.studioDetails.result.Type.Studio>["media"]
>;

const studioResponse = (media: StudioMedia) =>
	graphqlTestResponse(anilistQueries.studioDetails, {
		Studio: { media, siteUrl: null, name: "Studio" },
	});

const relatedPage = makeRelatedPage(provider.operations.related, "company", "1");

describe("company.anilist sandbox script", () => {
	it.effect("skips edges without a classifiable media", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				studioResponse({
					pageInfo: { hasNextPage: false },
					edges: [null, { node: null }, { node: { id: 2, type: null, title: null } }],
				}),
			);
			const result = yield* relatedPage(host, "company-to-anime", { page: 2 });
			expect(result).toEqual({ entities: [], coverage: { status: "complete" } });
		}),
	);
	it.effect("emits additive studio discoveries for each media type", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				studioResponse({
					pageInfo: { hasNextPage: false },
					edges: [
						{ node: anilistMediaReference(2, "ANIME", "Anime") },
						{ node: anilistMediaReference(2, "ANIME", "Anime") },
						{ node: anilistMediaReference(3, "MANGA", "Manga") },
					],
				}),
			);

			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "1" },
				host,
			);
			expect(result.properties).toEqual({
				alternateNames: [],
				sourceUrl: "https://anilist.co/studio/1",
			});
			expect(result.relatedEntityGroups).toEqual([
				{
					...completeAdditiveGroup,
					relationshipSchemaSlug: "company-to-anime",
					entities: [
						{
							name: "Anime",
							externalId: "2",
							providerSlug: "anime.anilist",
							relationshipProperties: { roles: [], roleCodes: ["studio"] },
						},
					],
				},
				{
					...completeAdditiveGroup,
					relationshipSchemaSlug: "company-to-manga",
					entities: [
						{
							name: "Manga",
							externalId: "3",
							providerSlug: "manga.anilist",
							relationshipProperties: { roles: [], roleCodes: ["studio"] },
						},
					],
				},
			]);
		}),
	);

	it.effect("resumes three studio pages without recursively populating titles", () =>
		Effect.gen(function* () {
			const requestedPages: number[] = [];

			const host = makeHost((_method, _url, options) => {
				const page = requestedPages.length + 1;
				expect(graphqlTestRequest(options)?.variables).toEqual({ page, id: 1 });
				requestedPages.push(page);
				return studioResponse({
					pageInfo: { hasNextPage: page < 3 },
					edges: [
						{
							node:
								page === 1
									? anilistMediaReference(2, "ANIME", "Anime")
									: anilistMediaReference(3, "MANGA", "Manga"),
						},
					],
				});
			});

			const details = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "1" },
				host,
			);
			expect(requestedPages).toEqual([1]);
			expect(details.relatedEntityGroups?.[0]).toEqual<unknown>(
				objectContaining({
					entities: [objectContaining({ externalId: "2" })],
					coverage: { status: "more", continuation: { page: 2 } },
				}),
			);
			const secondPage = yield* relatedPage(host, "company-to-manga", { page: 2 });
			expect(secondPage.coverage).toEqual({ status: "more", continuation: { page: 3 } });
			const result = yield* relatedPage(host, "company-to-manga", { page: 3 });
			expect(requestedPages).toEqual([1, 2, 3]);
			expect(result.coverage).toEqual({ status: "complete" });
			expect(result.entities).toEqual<unknown>([objectContaining({ externalId: "3" })]);
		}),
	);
});
