import { afterEach, expect } from "bun:test";

import type { JsonValue } from "@ryot-io/contract/schema/json";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { assert } from "@ryot-io/testing/assert";
import { it } from "@ryot-io/testing/effect-test";
import { sortBy } from "@ryot-io/ts-utils/lodash";

import { catalogMessage } from "../../../shared/messages.generated";
import {
	execution,
	hostFailure,
	hostSuccess,
	httpSuccess,
	integrationRecord,
} from "../../../tests/backend/automations/automation-test-utils";
import { MediaNormalizedSourceRecord } from "../../imports/collection-schemas";
import { mediaFilesystem, resetMediaFilesystem } from "../../imports/ingestion.test-support";
import plex from "./plex.sandbox";

const { manifest } = plex;

afterEach(resetMediaFilesystem);

const metadata = (items: Array<Record<string, JsonValue>>) => ({
	MediaContainer: { Metadata: items },
});

const show = (id: string) => ({
	ratingKey: id,
	title: `Show ${id}`,
	key: `/shows/${id}`,
	lastViewedAt: 1767225600,
	Guid: [{ id: `tmdb://${id}` }],
});

const episode = (index: number): Record<string, JsonValue> => ({
	parentIndex: 1,
	index: index + 1,
	lastViewedAt: 1767225600,
	title: `Episode ${index}`,
	ratingKey: `episode-${index}`,
});

const setup = (routes: Record<string, JsonValue>, syncCopies = false) => {
	const fs = mediaFilesystem({});
	const requests: string[] = [];
	const host = defineSandboxTestHost(manifest, {
		getCurrentIntegration: () =>
			hostSuccess(
				integrationRecord({
					provider: "plex_yank",
					providerSpecifics: { syncCopies, token: "token", baseUrl: "https://plex.test" },
				}),
			),
		httpCall: (_method, url) => {
			const path = url.replace("https://plex.test", "");
			requests.push(path);
			const response = routes[path];
			return response === undefined ? hostFailure("request failed") : httpSuccess(response);
		},
	});
	const run = Effect.fn(function* (carry?: Uint8Array) {
		if (carry) {
			fs.files.set("carry", carry.slice());
		}
		const { output } = yield* runSandboxTestScript(
			plex,
			carry ? { ingestionArtifacts: { runId: "run", captures: { carry: "durable-carry" } } } : {},
			host,
			execution,
		);
		const written = yield* Schema.decodeUnknownEffect(Schema.Array(MediaNormalizedSourceRecord))(
			yield* fs.records(),
		);
		const records = sortBy(written, ["itemIndex", "eventIndex"]);
		if (!output.carryFile) {
			return { records, carry: undefined };
		}
		const next = fs.scratch.get(output.carryFile);
		assert(next);
		return { records, carry: next.slice() };
	});
	return { run, requests };
};

for (const count of [128, 129, 300]) {
	it.live(`retains exact ${count}-leaf checkpoints, replay, and following show/movie indexes`, () =>
		Effect.gen(function* () {
			const { run, requests } = setup({
				"/library/metadata/43/allLeaves": metadata([episode(0)]),
				"/library/sections/shows/all?includeGuids=1": metadata([show("42"), show("43")]),
				"/library/metadata/42/allLeaves": metadata(
					Array.from({ length: count }, (_, index) => episode(index)),
				),
				"/library/sections/movies/all?includeGuids=1": metadata([
					{ title: "Movie", lastViewedAt: 1767225600, Guid: [{ id: "tmdb://44" }] },
				]),
				"/library/sections": {
					MediaContainer: {
						Directory: [
							{ key: "shows", type: "show" },
							{ key: "movies", type: "movie" },
						],
					},
				},
			});
			let window = yield* run();
			for (let offset = 0; offset < count; offset += 128) {
				if (offset > 0) {
					const { carry } = window;
					assert(carry);
					window = yield* run(carry);
					const fetched = requests.length;
					expect(yield* run(carry)).toEqual(window);
					expect(requests).toHaveLength(fetched);
				}
				const events = window.records.filter(
					(record) => record.itemIndex === 0 && record.group?.events.length,
				);
				expect(events).toMatchObject(
					Array.from({ length: Math.min(128, count - offset) }, (_, index) => ({
						itemIndex: 0,
						eventIndex: offset + index,
						operationId: JSON.stringify(["integration-plex-event", 0, offset + index]),
						group: {
							entityRef: { externalId: "42" },
							events: [
								{
									occurredAt: "2026-01-01T00:00:00.000Z",
									unresolvedEpisode: {
										type: "show",
										seasonNumber: 1,
										episodeNumber: offset + index + 1,
									},
									attribution: {
										sourceLabel: `Episode ${offset + index}`,
										sourceIdentifier: `episode-${offset + index}`,
										recordId: JSON.stringify(["plex-leaf", `episode-${offset + index}`]),
									},
								},
							],
						},
					})),
				);
			}
			if (count > 128) {
				window = yield* run(window.carry);
			}
			expect(window.carry).toBeUndefined();
			expect(
				window.records.filter((record) => record.itemIndex > 0 && record.group?.events.length),
			).toMatchObject([
				{
					itemIndex: 1,
					eventIndex: 0,
					group: { entityRef: { externalId: "43" } },
					operationId: '["integration-plex-event",1,0]',
				},
				{
					itemIndex: 2,
					eventIndex: 0,
					operationId: '["media-event",2,0]',
					group: {
						entityRef: { externalId: "44" },
						events: [
							{
								eventSchemaSlug: "complete",
								attribution: { sourceIdentifier: "2", recordId: '["plex-item",2]' },
							},
						],
					},
				},
			]);
			expect(requests).toEqual([
				"/library/sections",
				"/library/sections/shows/all?includeGuids=1",
				"/library/metadata/42/allLeaves",
				"/library/metadata/43/allLeaves",
				"/library/sections/movies/all?includeGuids=1",
			]);
		}),
	);
}

it.live("skips invalid and unwatched boundary leaves without shifting source IDs", () =>
	Effect.gen(function* () {
		const leaves = Array.from({ length: 260 }, (_, index) => episode(index));
		leaves[126] = { ...episode(126), lastViewedAt: "invalid" };
		leaves[127] = { index: 128, parentIndex: 1, title: "Unwatched" };
		leaves[128] = { lastViewedAt: 1767225600, title: "Missing coordinates" };
		leaves[129] = { index: 130, parentIndex: 1, title: "Fallback", lastViewedAt: 1767225600 };
		leaves[255] = { ...episode(255), lastViewedAt: "invalid" };
		leaves[256] = { index: 257, parentIndex: 1, title: "Unwatched" };
		const { run, requests } = setup({
			"/library/metadata/42/allLeaves": metadata(leaves),
			"/library/sections/shows/all?includeGuids=1": metadata([show("42")]),
			"/library/sections": { MediaContainer: { Directory: [{ key: "shows", type: "show" }] } },
		});
		const first = yield* run();
		expect(
			first.records.map(({ itemIndex, eventIndex, operationId }) => ({
				itemIndex,
				eventIndex,
				operationId,
			})),
		).toEqual(
			Array.from({ length: 126 }, (_, index) => ({
				itemIndex: 0,
				eventIndex: index,
				operationId: JSON.stringify(["integration-plex-event", 0, index]),
			})),
		);
		assert(first.carry);
		const second = yield* run(first.carry);
		expect(
			second.records.map(({ eventIndex, operationId }) => ({ eventIndex, operationId })),
		).toEqual(
			Array.from({ length: 126 }, (_, index) => ({
				eventIndex: 128 + index,
				operationId: JSON.stringify(["integration-plex-event", 0, 129 + index]),
			})),
		);
		expect(second.records[0]?.group?.events[0]?.attribution).toEqual({
			sourceLabel: "Fallback",
			sourceIdentifier: "/shows/42",
			recordId: '["plex-leaf",129]',
		});
		assert(second.carry);
		const final = yield* run(second.carry);
		expect(final.carry).toBeUndefined();
		expect(
			final.records
				.filter((record) => record.group?.events.length)
				.map(({ eventIndex, operationId }) => ({ eventIndex, operationId })),
		).toEqual([
			{ eventIndex: 256, operationId: '["integration-plex-event",0,257]' },
			{ eventIndex: 257, operationId: '["integration-plex-event",0,258]' },
			{ eventIndex: 258, operationId: '["integration-plex-event",0,259]' },
		]);
		expect(yield* run(second.carry)).toEqual(final);
		expect(requests).toHaveLength(3);
	}),
);

it.live("finishes an all-skipped episode window once before the next listing item", () =>
	Effect.gen(function* () {
		const { run, requests } = setup({
			"/library/metadata/43/allLeaves": metadata([]),
			"/library/sections/shows/all?includeGuids=1": metadata([show("42"), show("43")]),
			"/library/sections": { MediaContainer: { Directory: [{ key: "shows", type: "show" }] } },
			"/library/metadata/42/allLeaves": metadata([
				...Array.from({ length: 128 }, (_, index) => episode(index)),
				{ index: 129, parentIndex: 1, title: "Unwatched" },
			]),
		});
		const first = yield* run();
		assert(first.carry);
		const finalLeaves = yield* run(first.carry);
		expect(finalLeaves.records).toEqual([]);
		expect(yield* run(first.carry)).toEqual(finalLeaves);
		assert(finalLeaves.carry);
		const next = yield* run(finalLeaves.carry);
		expect(next.carry).toBeUndefined();
		expect(next.records).toMatchObject([]);
		expect(requests).toEqual([
			"/library/sections",
			"/library/sections/shows/all?includeGuids=1",
			"/library/metadata/42/allLeaves",
			"/library/metadata/43/allLeaves",
		]);
	}),
);

it.live(
	"advances skipped and failed libraries without reusing indexes and reports incomplete shows",
	() =>
		Effect.gen(function* () {
			const { run, requests } = setup({
				"/library/sections/empty/all?includeGuids=1": {},
				"/library/metadata/45/allLeaves": metadata([episode(0)]),
				"/library/sections": {
					MediaContainer: {
						Directory: [
							{ key: "music", type: "artist" },
							{ key: "empty", type: "movie" },
							{ key: "failed", type: "movie" },
							{ key: "shows", type: "show" },
						],
					},
				},
				"/library/sections/shows/all?includeGuids=1": metadata([
					show("42"),
					{ title: "Missing key", lastViewedAt: 1767225600, Guid: [{ id: "tmdb://43" }] },
					{ title: "Unwatched", Guid: [{ id: "tmdb://44" }] },
					{ title: "Missing ID", lastViewedAt: 1767225600 },
					show("45"),
				]),
			});
			const { carry, records } = yield* run();
			expect(carry).toBeUndefined();
			expect(records).toMatchObject([
				{
					itemIndex: 0,
					operationId: '["media-source",0,0,0]',
					failure: { stage: "source_fetch", detail: catalogMessage("import-failure.fetch-failed") },
				},
				{
					itemIndex: 1,
					operationId: '["media-source",1,0,0]',
					failure: { stage: "source_fetch", detail: catalogMessage("import-failure.fetch-failed") },
				},
				{
					itemIndex: 2,
					operationId: '["media-source",2,0,0]',
					failure: { detail: catalogMessage("import-failure.malformed-item") },
				},
				{
					itemIndex: 4,
					operationId: '["media-source",4,0,0]',
					failure: { stage: "input_transformation" },
				},
				{ itemIndex: 5, eventIndex: 0, operationId: '["integration-plex-event",5,0]' },
			]);
			expect(requests).toEqual([
				"/library/sections",
				"/library/sections/empty/all?includeGuids=1",
				"/library/sections/failed/all?includeGuids=1",
				"/library/sections/shows/all?includeGuids=1",
				"/library/metadata/42/allLeaves",
				"/library/metadata/45/allLeaves",
			]);
		}),
);

it.live(
	"reads the copies of many owned items with few requests and reports only missing ones",
	() =>
		Effect.gen(function* () {
			const movies = Array.from({ length: 120 }, (_, index) => ({
				title: `Movie ${index}`,
				ratingKey: `movie-${index}`,
				Guid: [{ id: `tmdb://${index}` }],
			}));
			const details = (from: number, to: number) => {
				const batch = movies.slice(from, to);
				return [
					`/library/metadata/${batch.map(({ ratingKey }) => ratingKey).join(",")}`,
					metadata(
						batch
							.filter(({ ratingKey }) => ratingKey !== "movie-70")
							.map((movie) =>
								Object.assign(
									{
										Media:
											movie.ratingKey === "movie-3"
												? "unreadable"
												: [{ id: `v-${movie.ratingKey}` }],
									},
									movie,
								),
							),
					),
				] as const;
			};
			const { run, requests } = setup(
				{
					...Object.fromEntries([details(0, 50), details(50, 100), details(100, 120)]),
					"/library/sections/movies/all?includeGuids=1": metadata(movies),
					"/library/sections": {
						MediaContainer: { Directory: [{ key: "movies", type: "movie" }] },
					},
				},
				true,
			);
			const { carry, records } = yield* run();
			expect(carry).toBeUndefined();
			expect(requests).toHaveLength(5);
			expect(records.filter(({ failure }) => failure).map(({ itemIndex }) => itemIndex)).toEqual([
				3, 70,
			]);
			expect(
				records.flatMap(({ group }) => group?.copies?.map(({ sourceId }) => sourceId) ?? []),
			).toHaveLength(118);
		}),
);
