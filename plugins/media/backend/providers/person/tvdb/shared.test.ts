import { describe, expect } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import {
	httpSuccess,
	makeProviderTestHost,
	providerCache,
	providerConfig,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";
import { details } from "./shared";

const makeHost = makeProviderTestHost(provider.manifest, {
	...providerCache("Bearer test-token"),
	getPluginConfig: providerConfig("test-api-key"),
});

const detailsHost = (person: unknown, translation: unknown = { data: {} }) =>
	makeHost((_method, url) =>
		new URL(url).pathname.includes("/translations")
			? httpSuccess(translation)
			: httpSuccess({ data: person }),
	);

describe("person.tvdb sandbox script", () => {
	it.effect("splits person-side characters into additive movie and show groups", () =>
		Effect.gen(function* () {
			const host = detailsHost({
				name: "Person Name",
				characters: [
					{ movieId: 10, name: "Hero", peopleType: "Actor", movie: { name: "Film A" } },
					{ movie_id: 10, name: "Villain", people_type: "Director" },
					{ movieId: 10, name: "Hero", peopleType: "Actor" },
					{ seriesId: 20, name: "Hero", peopleType: "Writer", series: { name: "Show B" } },
					{ series_id: 20, name: "Villain", people_type: "Producer" },
					{ seriesId: 20, name: "Hero", peopleType: "Writer" },
					{ series_id: 30 },
				],
			});

			const result = yield* runProviderTest("details", details, { externalId: "1" }, host);
			expect(result.relatedEntityGroups).toMatchObject([
				{
					direction: "outgoing",
					synchronization: "additive",
					coverage: { status: "complete" },
					relationshipSchemaSlug: "person-to-movie",
					entities: [
						{
							externalId: "10",
							providerSlug: "movie.tvdb",
							relationshipProperties: {
								character: "Hero / Villain",
								roles: ["Actor", "Director"],
								creditKinds: ["cast", "crew"],
							},
						},
					],
				},
				{
					direction: "outgoing",
					synchronization: "additive",
					coverage: { status: "complete" },
					relationshipSchemaSlug: "person-to-show",
					entities: [
						{
							externalId: "20",
							providerSlug: "show.tvdb",
							relationshipProperties: {
								creditKinds: ["crew"],
								character: "Hero / Villain",
								roles: ["Writer", "Producer"],
							},
						},
						{ externalId: "30", providerSlug: "show.tvdb" },
					],
				},
			]);
		}),
	);

	it.effect("maps gender, biography description fallback, dates, and slug sourceUrl", () =>
		Effect.gen(function* () {
			const host = detailsHost({
				name: "P",
				gender: 2,
				slug: "john-doe",
				birth: "1980-01-01",
				death: "2020-01-01",
				birthPlace: "New York",
				image: "http://img/1.jpg",
				biographies: [{ biography: "Bio text" }],
			});

			const result = yield* runProviderTest("details", details, { externalId: "5" }, host);
			expect(result.name).toBe("P");
			expect(result.properties).toEqual({
				gender: "Female",
				alternateNames: [],
				birthPlace: "New York",
				birthDate: "1980-01-01",
				deathDate: "2020-01-01",
				description: "Bio text",
				sourceUrl: "https://www.thetvdb.com/people/john-doe",
				images: [{ type: "remote", purpose: "profile", url: "http://img/1.jpg" }],
			});
		}),
	);

	it.effect("falls back to id sourceUrl and null gender, honoring translation overrides", () =>
		Effect.gen(function* () {
			const host = detailsHost(
				{ name: "P", gender: 99, biographies: [{ biography: "Bio" }] },
				{ data: { name: "Trans Name", overview: "Trans desc" } },
			);

			const result = yield* runProviderTest("details", details, { externalId: "5" }, host);
			expect(result.name).toBe("Trans Name");
			expect(result.properties).toMatchObject({
				gender: null,
				birthDate: null,
				deathDate: null,
				birthPlace: null,
				description: "Trans desc",
				sourceUrl: "https://www.thetvdb.com/people/5",
			});
		}),
	);
});
