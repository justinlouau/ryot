import { describe, expect } from "bun:test";

import { graphqlTestRequest } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";
import { objectContaining } from "@ryot-io/testing/matchers";

import {
	completeAdditiveGroup,
	makeProviderTestHost,
	makeRelatedPage,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import { mediaFailureMessage } from "../../../lib/error-message";
import { anilistMediaReference, anilistStaff } from "../../../lib/vendors/anilist.test-support";
import provider from "./provider.sandbox";

const makeHost = makeProviderTestHost(provider.manifest);

const relatedPage = makeRelatedPage(provider.operations.related, "person", "1");

describe("person.anilist sandbox script", () => {
	it.effect("completes an empty resumed terminal staff page", () =>
		Effect.gen(function* () {
			const host = makeHost(() => anilistStaff({}));
			const result = yield* relatedPage(host, "person-to-anime", { page: 2 });
			expect(result).toEqual({ entities: [], coverage: { status: "complete" } });
		}),
	);
	it.effect.each(["malformed", "failure"])(
		"fails a %s resumed staff page without publishing success",
		(kind) =>
			Effect.gen(function* () {
				const host = makeHost(() =>
					kind === "failure"
						? Effect.fail({ message: "Staff page unavailable" })
						: anilistStaff({ staffMedia: { edges: [], pageInfo: null } }),
				);
				const error = yield* Effect.flip(relatedPage(host, "person-to-anime", { page: 2 }));
				expect(mediaFailureMessage(error)).toContain(
					kind === "failure" ? "Staff page unavailable" : "connection is malformed",
				);
			}),
	);
	it.effect("emits additive anime and manga credit discoveries", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				anilistStaff({
					characterMedia: {
						pageInfo: { hasNextPage: false },
						edges: [
							{
								node: anilistMediaReference(2, "ANIME", "Anime Credit"),
								characters: [
									{ name: { full: "Hero" } },
									{ name: { full: "Villain" } },
									{ name: { full: "Hero" } },
									null,
								],
							},
						],
					},
					staffMedia: {
						pageInfo: { hasNextPage: false },
						edges: [
							{ staffRole: "Writer", node: anilistMediaReference(3, "MANGA", "Manga Credit") },
							{ staffRole: "Illustrator", node: anilistMediaReference(3, "MANGA", "Manga Credit") },
							{ staffRole: "Director", node: anilistMediaReference(2, "ANIME", "Anime Credit") },
						],
					},
				}),
			);

			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "1" },
				host,
			);
			expect(result.relatedEntityGroups).toEqual([
				{
					...completeAdditiveGroup,
					relationshipSchemaSlug: "person-to-anime",
					entities: [
						{
							externalId: "2",
							name: "Anime Credit",
							providerSlug: "anime.anilist",
							relationshipProperties: {
								roles: ["Director"],
								roleCodes: ["voice_actor"],
								character: "Hero / Villain",
							},
						},
					],
				},
				{
					...completeAdditiveGroup,
					relationshipSchemaSlug: "person-to-manga",
					entities: [
						{
							externalId: "3",
							name: "Manga Credit",
							providerSlug: "manga.anilist",
							relationshipProperties: { roles: ["Writer", "Illustrator"] },
						},
					],
				},
			]);
		}),
	);

	it.effect("resumes three character and staff media pages without recursive population", () =>
		Effect.gen(function* () {
			const requestedPages: number[] = [];

			const host = makeHost((_method, _url, options) => {
				const page = requestedPages.length + 1;
				expect(graphqlTestRequest(options)?.variables).toEqual({ page, id: 1 });
				requestedPages.push(page);
				return anilistStaff({
					staffMedia: {
						pageInfo: { hasNextPage: page < 3 },
						edges:
							page === 1
								? []
								: [
										{
											staffRole: "Writer",
											node: anilistMediaReference(3, "MANGA", "Manga Credit"),
										},
									],
					},
					characterMedia: {
						pageInfo: { hasNextPage: page < 3 },
						edges:
							page === 1
								? [
										{
											characters: [{ name: { full: "Hero" } }],
											node: anilistMediaReference(2, "ANIME", "Anime Credit"),
										},
									]
								: [],
					},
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
			const secondPage = yield* relatedPage(host, "person-to-manga", { page: 2 });
			expect(secondPage).toEqual<unknown>({
				coverage: { status: "more", continuation: { page: 3 } },
				entities: [
					objectContaining({ externalId: "3", relationshipProperties: { roles: ["Writer"] } }),
				],
			});
			const result = yield* relatedPage(host, "person-to-manga", { page: 3 });
			expect(requestedPages).toEqual([1, 2, 3]);
			expect(result.coverage).toEqual({ status: "complete" });
		}),
	);

	it.effect("formats fuzzy dates and preserves biography line breaks", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				anilistStaff({
					gender: "Male",
					homeTown: "Tokyo, Japan",
					image: { large: "https://img/creator.jpg" },
					dateOfBirth: { day: 9, month: 2, year: 1970 },
					dateOfDeath: { day: null, month: 12, year: 2020 },
					description: 'First line<br><span class="markdown_spoiler">Second line</span>',
				}),
			);

			const result = yield* runProviderTest(
				"details",
				provider.operations.details,
				{ externalId: "9" },
				host,
			);
			expect(result.name).toBe("Creator");
			expect(result.properties).toEqual({
				gender: "Male",
				deathDate: null,
				alternateNames: [],
				birthDate: "1970-02-09",
				birthPlace: "Tokyo, Japan",
				sourceUrl: "https://anilist.co/staff/9",
				description: "First line\\\n:spoiler[Second line]",
			});
			expect(result.assets).toMatchObject([
				{ type: "remote", purpose: "profile", url: "https://img/creator.jpg" },
			]);
		}),
	);
});
