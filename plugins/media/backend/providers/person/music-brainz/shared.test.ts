import { describe, expect } from "bun:test";

import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { assert } from "@ryot-io/testing/assert";
import { it } from "@ryot-io/testing/effect-test";

import {
	completeAdditiveGroup,
	httpSuccess,
	makeMusicBrainzTestHost,
	makeRelatedPage,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";
import { details } from "./shared";

const makeHost = makeMusicBrainzTestHost(provider.manifest);
const relatedPage = makeRelatedPage(provider.operations.related, "person", "a1");

describe("person.music-brainz sandbox script", () => {
	it.effect("builds recordings and release-group relations from complete browse inventories", () =>
		Effect.gen(function* () {
			const host = makeHost((url) => {
				if (url.includes("/recording?")) {
					return { "recording-count": 1, recordings: [{ id: "r1", title: "Song One" }] };
				}
				if (url.includes("/release-group?")) {
					return { "release-group-count": 1, "release-groups": [{ id: "g1", title: "Album One" }] };
				}
				return { name: "Artist One" };
			});

			const result = yield* runProviderTest("details", details, { externalId: "a1" }, host);
			expect(result.relatedEntityGroups).toMatchObject([
				{
					...completeAdditiveGroup,
					relationshipSchemaSlug: "person-to-music",
					entities: [{ externalId: "r1", providerSlug: "music.music-brainz" }],
				},
				{
					...completeAdditiveGroup,
					relationshipSchemaSlug: "person-to-music-group",
					entities: [{ externalId: "g1", providerSlug: "music-group.music-brainz" }],
				},
			]);
		}),
	);

	it.effect(
		"uses browse counts for separate root continuations instead of embedded release groups",
		() =>
			Effect.gen(function* () {
				const host = makeHost((url) => {
					const request = new URL(url);
					if (request.pathname === "/ws/2/recording") {
						return { "recording-count": 250, recordings: [{ id: "r1", title: "First" }] };
					}
					if (request.pathname === "/ws/2/release-group") {
						expect(request.searchParams.get("release-group-status")).toBe("all");
						return {
							"release-group-count": 10,
							"release-groups": [{ id: "g1", title: "First album" }],
						};
					}
					expect(request.searchParams.get("inc")).toBe("aliases");
					return {
						name: "Artist",
						"release-groups": [{ id: "embedded", title: "Truncated lookup" }],
					};
				});
				const result = yield* runProviderTest("details", details, { externalId: "a1" }, host);
				expect(
					result.relatedEntityGroups?.map((group) => [
						group.coverage,
						group.entities.map((entity) => entity.externalId),
					]),
				).toEqual([
					[{ status: "more", continuation: { offset: 1, total: 250 } }, ["r1"]],
					[{ status: "more", continuation: { offset: 1, total: 10 } }, ["g1"]],
				]);
			}),
	);

	for (const [relationshipSchemaSlug, entity, key] of [
		["person-to-music", "recording", "recordings"],
		["person-to-music-group", "release-group", "release-groups"],
	] as const) {
		it.effect(
			`pages ${relationshipSchemaSlug} through three browse pages without recursive population`,
			() =>
				Effect.gen(function* () {
					const offsets: number[] = [];
					const host = makeHost((url) => {
						const request = new URL(url);
						expect(request.pathname).toBe(`/ws/2/${entity}`);
						expect(request.searchParams.get("limit")).toBe("100");
						const offset = Number(request.searchParams.get("offset"));
						offsets.push(offset);
						return {
							[`${entity}-count`]: 5,
							[`${entity}-offset`]: offset,
							[key]:
								offset === 1
									? [
											{ id: "r1", title: "One" },
											{ id: "r1", title: "Duplicate" },
										]
									: [{ title: "Later", id: `r${offset}` }],
						};
					});

					const result = yield* relatedPage(host, relationshipSchemaSlug, { total: 5, offset: 1 });
					expect(offsets).toEqual([1, 3, 4]);
					expect(result.coverage).toEqual({ status: "complete" });
					expect(result.entities.map((item) => item.externalId)).toEqual(["r1", "r3", "r4"]);
				}),
		);
	}

	it.effect(
		"resumes a large inventory through terminal coverage without dropping source entities",
		() =>
			Effect.gen(function* () {
				const host = makeHost((url) => {
					const offset = Number(new URL(url).searchParams.get("offset"));
					return {
						"recording-count": 23,
						"recording-offset": offset,
						recordings: [{ id: `r${offset}` }],
					};
				});

				const first = yield* relatedPage(host, "person-to-music", { offset: 0, total: 23 });
				assert(first.coverage.status === "more");
				expect(first.entities).toHaveLength(10);
				expect(first.coverage.continuation).toEqual({ total: 23, offset: 10 });
				expect(
					new TextEncoder().encode(
						yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
							first.coverage.continuation,
						),
					).byteLength,
				).toBeLessThan(4096);
				const second = yield* relatedPage(host, "person-to-music", first.coverage.continuation);
				assert(second.coverage.status === "more");
				expect(second.entities).toHaveLength(10);
				expect(second.coverage.continuation).toEqual({ total: 23, offset: 20 });
				const last = yield* relatedPage(host, "person-to-music", second.coverage.continuation);
				expect(last.entities.map((item) => item.externalId)).toEqual(["r20", "r21", "r22"]);
				expect(last.coverage).toEqual({ status: "complete" });
				expect(
					[...first.entities, ...second.entities, ...last.entities].map((item) => item.externalId),
				).toEqual(Array.from({ length: 23 }, (_, index) => `r${index}`));
			}),
	);

	it.effect.each([
		{},
		{ recordings: [] },
		{ recordings: [{ title: "No ID" }] },
		{ "recording-count": 8, recordings: [{ id: "r1" }] },
	])("does not accept an incomplete or inconsistent page", (page) =>
		Effect.gen(function* () {
			const error = yield* relatedPage(
				makeHost(() => page),
				"person-to-music",
				{ total: 3, offset: 1 },
			).pipe(Effect.flip);
			expect(error.message).toContain("MusicBrainz");
		}),
	);

	it.effect("fails the page batch if a later upstream call fails", () =>
		Effect.gen(function* () {
			const seen: number[] = [];
			const host = defineSandboxTestHost(provider.manifest, {
				httpCall: (_method, url) => {
					const offset = Number(new URL(url).searchParams.get("offset"));
					seen.push(offset);
					return offset === 2
						? Effect.fail({ message: "browse unavailable" })
						: httpSuccess({ "recording-count": 4, recordings: [{ id: `r${offset}` }] });
				},
			});
			const error = yield* relatedPage(host, "person-to-music", { total: 4, offset: 0 }).pipe(
				Effect.flip,
			);
			expect(error.message).toContain("browse unavailable");
			expect(seen).toEqual([0, 1, 2]);
		}),
	);
});
