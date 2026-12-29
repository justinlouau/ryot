import { describe, expect } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import {
	httpSuccess,
	makeProviderTestHost,
	providerConfig,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import { mediaFailureMessage } from "../../../lib/error-message";
import provider from "./provider.sandbox";
import { details } from "./shared";

const makeHost = makeProviderTestHost(provider.manifest, {
	getPluginConfig: providerConfig((key) => (key === "metronUsername" ? "user" : "pass")),
});

describe("comic-book-group.metron sandbox script", () => {
	it.effect("maps series search hits with issue_count metadata", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				httpSuccess({
					count: 1,
					next: null,
					results: [
						{ id: 10, name: "Saga", issue_count: 60, series: "Saga (2012)" },
						{ id: 11, series: "" },
					],
				}),
			);

			const result = yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 1, pageSize: 20, query: "saga" },
				host,
			);
			expect(result.items).toEqual([{ metadata: [60], externalId: "10", title: "Saga (2012)" }]);
			expect(result.details).toEqual({ totalItems: 1, nextPage: null });
		}),
	);

	it.effect("sets nextPage when the payload reports a next link", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				httpSuccess({
					count: 100,
					next: "https://metron.cloud/api/series/?page=2",
					results: [{ id: 10, issue_count: 60, series: "Saga (2012)" }],
				}),
			);

			const result = yield* runProviderTest(
				"search",
				provider.operations.search,
				{ page: 1, pageSize: 20, query: "saga" },
				host,
			);
			expect(result.details).toEqual({ nextPage: 2, totalItems: 100 });
		}),
	);

	for (const [label, options, seriesTypeId] of [
		["no format", {}, null],
		["a format", { format: "trade-paperback" }, "10"],
	] as const) {
		it.effect(`searches series with ${label}`, () =>
			Effect.gen(function* () {
				const requestedSeriesTypeIds: Array<null | string> = [];
				const host = makeHost((_method, url) => {
					requestedSeriesTypeIds.push(new URL(url).searchParams.get("series_type_id"));
					return httpSuccess({ count: 0, next: null, results: [] });
				});

				yield* runProviderTest(
					"search",
					provider.operations.search,
					{ options, page: 1, pageSize: 20, query: "hulk" },
					host,
				);
				expect(requestedSeriesTypeIds).toEqual([seriesTypeId]);
			}),
		);
	}

	it.effect("maps series details and orders member issues", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) => {
				if (url.includes("/issue_list/")) {
					return httpSuccess({
						results: [
							{ id: 1, issue: "Saga TPB (2012) #1" },
							{ id: 2, issue: "Saga TPB (2012) #2" },
						],
					});
				}
				return httpSuccess({
					name: "Saga",
					issue_count: 2,
					year_began: 2012,
					desc: "A comic.",
					series_type: { id: 10, name: "Trade Paperback" },
				});
			});

			const result = yield* runProviderTest("details", details, { externalId: "10" }, host);
			expect(result.name).toBe("Saga TPB (2012)");
			expect(result.relatedEntityGroups).toEqual([
				{
					direction: "outgoing",
					coverage: { status: "complete" },
					synchronization: "authoritative",
					relationshipSchemaSlug: "comic-book-group-to-comic-book",
					entities: [
						{
							externalId: "1",
							name: "Saga TPB (2012) #1",
							providerSlug: "comic-book.metron",
							relationshipProperties: { order: 1 },
						},
						{
							externalId: "2",
							name: "Saga TPB (2012) #2",
							providerSlug: "comic-book.metron",
							relationshipProperties: { order: 2 },
						},
					],
				},
			]);
			expect(result.properties).toEqual({
				parts: 2,
				images: [],
				description: "A comic.",
				sourceUrl: "https://metron.cloud/series/10",
			});
		}),
	);

	it.effect("fails when the issue-list results field is missing", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) =>
				url.includes("/issue_list/")
					? httpSuccess({ count: 0, next: null })
					: httpSuccess({ name: "Saga", issue_count: 0 }),
			);

			const error = yield* runProviderTest("details", details, { externalId: "10" }, host).pipe(
				Effect.flip,
			);
			expect(mediaFailureMessage(error)).toContain("issue-list results are malformed");
		}),
	);

	it.effect("accepts an empty issue list when the source is exhausted", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) =>
				url.includes("/issue_list/")
					? httpSuccess({ count: 0, next: null, results: [] })
					: httpSuccess({ name: "Saga", issue_count: 0 }),
			);

			const result = yield* runProviderTest("details", details, { externalId: "10" }, host);
			expect(result.relatedEntityGroups?.[0]).toMatchObject({
				entities: [],
				coverage: { status: "complete" },
			});
		}),
	);

	for (const [label, issue] of [
		["identity", { issue: "Saga #101" }],
		["name", { id: 101 }],
	] as const) {
		it.effect(`rejects an invalid issue ${label} on the terminal issue-list page`, () =>
			Effect.gen(function* () {
				const host = makeHost((_method, url) =>
					url.includes("/issue_list/")
						? httpSuccess({ count: 101, next: null, results: [issue] })
						: httpSuccess({ name: "Saga", issue_count: 101 }),
				);

				const error = yield* runProviderTest(
					"related",
					provider.operations.related,
					{
						properties: {},
						externalId: "10",
						direction: "outgoing",
						entitySchemaSlug: "comic-book-group",
						continuation: { page: 2, offset: 100 },
						relationshipSchemaSlug: "comic-book-group-to-comic-book",
					},
					host,
				).pipe(Effect.flip);
				expect(mediaFailureMessage(error)).toContain("invalid issue");
			}),
		);
	}

	it.effect("rejects an empty issue page while the source reports remaining issues", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) =>
				url.includes("/issue_list/")
					? httpSuccess({ count: 101, next: null, results: [] })
					: httpSuccess({ name: "Saga", issue_count: 101 }),
			);

			const error = yield* runProviderTest(
				"related",
				provider.operations.related,
				{
					properties: {},
					externalId: "10",
					direction: "outgoing",
					entitySchemaSlug: "comic-book-group",
					continuation: { page: 2, offset: 100 },
					relationshipSchemaSlug: "comic-book-group-to-comic-book",
				},
				host,
			).pipe(Effect.flip);
			expect(mediaFailureMessage(error)).toContain("empty before coverage is complete");
		}),
	);

	it.effect("follows issue pages beyond 100 results and preserves order across continuations", () =>
		Effect.gen(function* () {
			const requestedPages: number[] = [];
			const host = makeHost((_method, url) => {
				const requestUrl = new URL(url);
				if (requestUrl.pathname.includes("/issue_list/")) {
					const page = Number(requestUrl.searchParams.get("page"));
					requestedPages.push(page);
					const start = (page - 1) * 100 + 1;
					const length = page === 4 ? 1 : 100;
					return httpSuccess({
						count: 301,
						results: Array.from({ length }, (_, index) => ({
							id: start + index,
							issue: `Issue ${start + index}`,
						})),
						next:
							page < 4
								? `https://metron.cloud/api/series/10/issue_list/?page_size=100&page=${page + 1}`
								: null,
					});
				}
				return httpSuccess({ name: "Saga", issue_count: 301 });
			});

			const first = yield* runProviderTest("details", details, { externalId: "10" }, host);
			const firstGroup = first.relatedEntityGroups?.[0];
			expect(firstGroup?.coverage).toEqual({
				status: "more",
				continuation: { page: 2, offset: 100 },
			});
			expect(firstGroup?.entities[0]?.relationshipProperties).toEqual({ order: 1 });
			let continuation =
				firstGroup?.coverage.status === "more" ? firstGroup.coverage.continuation : null;
			const relatedEntities: Array<{ externalId: string; relationshipProperties?: unknown }> = [];
			while (continuation !== null) {
				const result = yield* runProviderTest(
					"related",
					provider.operations.related,
					{
						continuation,
						properties: {},
						externalId: "10",
						direction: "outgoing",
						entitySchemaSlug: "comic-book-group",
						relationshipSchemaSlug: "comic-book-group-to-comic-book",
					},
					host,
				);
				relatedEntities.push(...result.entities);
				continuation = result.coverage.status === "more" ? result.coverage.continuation : null;
			}
			expect(requestedPages).toEqual([1, 2, 3, 4]);
			expect(relatedEntities).toHaveLength(201);
			expect(relatedEntities[0]).toMatchObject({
				externalId: "101",
				relationshipProperties: { order: 101 },
			});
			expect(relatedEntities[99]).toMatchObject({
				externalId: "200",
				relationshipProperties: { order: 200 },
			});
			expect(relatedEntities[100]).toMatchObject({
				externalId: "201",
				relationshipProperties: { order: 201 },
			});
			expect(relatedEntities.at(-1)).toMatchObject({
				externalId: "301",
				relationshipProperties: { order: 301 },
			});
		}),
	);

	it.effect("deduplicates duplicate issue IDs while retaining the first order", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) =>
				url.includes("/issue_list/")
					? httpSuccess({
							count: 3,
							results: [
								{ id: 1, issue: "First" },
								{ id: 1, issue: "Duplicate" },
								{ id: 2, issue: "Second" },
							],
						})
					: httpSuccess({ name: "Saga", issue_count: 3 }),
			);
			const result = yield* runProviderTest("details", details, { externalId: "10" }, host);
			expect(result.relatedEntityGroups?.[0]?.entities).toMatchObject([
				{ name: "First", externalId: "1", relationshipProperties: { order: 1 } },
				{ name: "Second", externalId: "2", relationshipProperties: { order: 3 } },
			]);
		}),
	);

	it.effect("uses the upstream count when a next link is absent", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) => {
				const requestUrl = new URL(url);
				if (!requestUrl.pathname.includes("/issue_list/")) {
					return httpSuccess({ name: "Saga", issue_count: 2 });
				}
				return requestUrl.searchParams.get("page") === "1"
					? httpSuccess({ count: 2, next: null, results: [{ id: 1, issue: "First" }] })
					: httpSuccess({ count: 2, next: null, results: [{ id: 2, issue: "Second" }] });
			});

			const first = yield* runProviderTest("details", details, { externalId: "10" }, host);
			const firstGroup = first.relatedEntityGroups?.[0];
			if (firstGroup?.coverage.status !== "more") {
				throw new Error("Expected count-based issue-list continuation");
			}
			expect(firstGroup.coverage.continuation).toEqual({ page: 2, offset: 1 });
			const result = yield* runProviderTest(
				"related",
				provider.operations.related,
				{
					properties: {},
					externalId: "10",
					direction: "outgoing",
					entitySchemaSlug: "comic-book-group",
					continuation: firstGroup.coverage.continuation,
					relationshipSchemaSlug: "comic-book-group-to-comic-book",
				},
				host,
			);
			expect(result.coverage).toEqual({ status: "complete" });
			expect(result.entities).toMatchObject([
				{ externalId: "2", relationshipProperties: { order: 2 } },
			]);
		}),
	);

	it.effect("rejects non-canonical upstream next URLs", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) =>
				url.includes("/issue_list/")
					? httpSuccess({
							count: 101,
							results: [],
							next: "https://example.com/series/10/issue_list/?page=2",
						})
					: httpSuccess({ name: "Saga", issue_count: 101 }),
			);
			const error = yield* runProviderTest("details", details, { externalId: "10" }, host).pipe(
				Effect.flip,
			);
			expect(mediaFailureMessage(error)).toContain("outside the canonical API path");
		}),
	);

	it.effect("fails a related page request instead of publishing it as complete", () =>
		Effect.gen(function* () {
			const host = makeHost((_method, url) =>
				url.includes("/issue_list/")
					? Effect.fail({ message: "Metron unavailable" })
					: httpSuccess({ name: "Saga", issue_count: 101 }),
			);
			const error = yield* runProviderTest(
				"related",
				provider.operations.related,
				{
					properties: {},
					externalId: "10",
					direction: "outgoing",
					entitySchemaSlug: "comic-book-group",
					continuation: { page: 2, offset: 100 },
					relationshipSchemaSlug: "comic-book-group-to-comic-book",
				},
				host,
			).pipe(Effect.flip);
			expect(mediaFailureMessage(error)).toContain("Metron unavailable");
		}),
	);
});
