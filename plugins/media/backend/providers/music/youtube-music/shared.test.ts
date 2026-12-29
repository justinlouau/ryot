import { describe, expect } from "bun:test";

import { configureApprovedDependencyRuntime } from "@ryot-io/plugin-backend-sdk/dependency-runtime";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { UTC } from "@ryot-io/plugin-kit/schema";
import { it } from "@ryot-io/testing/effect-test";

import { historyOffNotice } from "../../../../tests/backend/youtube-history-fixtures";
import { mediaFailureMessage } from "../../../lib/error-message";
import { buildHistory, buildTrackDetails } from "./shared";

configureApprovedDependencyRuntime((operation) => operation());

const historyItem = (videoId: string, title: string) => ({
	musicResponsiveListItemRenderer: {
		playlistItemData: { videoId },
		flexColumns: [
			{ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: title }] } } },
		],
	},
});

const historyResponse = (contents: readonly unknown[]) => ({
	contents: {
		singleColumnBrowseResultsRenderer: {
			tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents } } } }],
		},
	},
});

const historyShelf = (title: string, contents: readonly unknown[]) => ({
	musicShelfRenderer: { contents, title: { runs: [{ text: title }] } },
});

const trackDetailsClient = (track: Record<string, unknown>) => ({
	music: {
		getUpNext: () =>
			Promise.resolve({ contents: [{ title: "Source", video_id: "track-1", ...track }] }),
	},
});

describe("music.youtube-music sandbox script", () => {
	it.effect("keeps queue neighbors as related entities", () =>
		Effect.gen(function* () {
			const client = {
				music: {
					getUpNext: () =>
						Promise.resolve({
							contents: [
								{ artists: [], title: "Source", video_id: "track-1" },
								{ title: "Pick One", video_id: "track-2" },
								{ title: "Pick One", video_id: "track-2" },
								{ title: "Pick Two", video_id: "track-3" },
							],
						}),
				},
			};
			const details = yield* buildTrackDetails(client, "track-1");

			const suggestions = details.relatedEntityGroups.find(
				({ relationshipSchemaSlug }) => relationshipSchemaSlug === "media-suggestion",
			);
			expect(suggestions).toMatchObject({
				direction: "outgoing",
				synchronization: "authoritative",
				coverage: { status: "complete" },
			});
			expect(suggestions?.entities.map(({ externalId }) => externalId)).toEqual([
				"track-2",
				"track-3",
			]);
		}),
	);
	it.effect.each([
		{},
		{ artists: null },
		{ artists: [null] },
		{ artists: [{ name: "Artist" }] },
		{ artists: [{ name: "Artist", channel_id: "  " }] },
		{ artists: [{ name: "Artist", channel_id: "artist-1" }, {}] },
	])("rejects malformed YouTube Music artist inventory %#", (track) =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(buildTrackDetails(trackDetailsClient(track), "track-1"));
			expect(mediaFailureMessage(error)).toContain("YouTube Music track artist");
		}),
	);
	it.effect("keeps artist name fallback and merges duplicate artists", () =>
		Effect.gen(function* () {
			const client = trackDetailsClient({
				artists: [
					{ channel_id: "artist-1" },
					{ name: "Artist", channel_id: "artist-1" },
					{ channel_id: "artist-2" },
				],
			});
			const details = yield* buildTrackDetails(client, "track-1");
			expect(details.relatedEntityGroups[0]).toEqual({
				direction: "incoming",
				coverage: { status: "complete" },
				synchronization: "authoritative",
				relationshipSchemaSlug: "person-to-music",
				entities: [
					{
						name: "Artist",
						externalId: "artist-1",
						providerSlug: "person.youtube-music",
						relationshipProperties: { roles: [], roleCodes: ["artist"] },
					},
					{
						name: "Loading...",
						externalId: "artist-2",
						providerSlug: "person.youtube-music",
						relationshipProperties: { roles: [], roleCodes: ["artist"] },
					},
				],
			});
		}),
	);
	it.effect("accepts an explicit empty artist inventory as complete", () =>
		Effect.gen(function* () {
			const client = trackDetailsClient({ artists: [] });
			const details = yield* buildTrackDetails(client, "track-1");
			expect(details.properties.byVariousArtists).toBeNull();
			expect(details.relatedEntityGroups[0]).toEqual({
				entities: [],
				direction: "incoming",
				coverage: { status: "complete" },
				synchronization: "authoritative",
				relationshipSchemaSlug: "person-to-music",
			});
		}),
	);
	it.effect("collects only today's tracks from YouTube Music history", () =>
		Effect.gen(function* () {
			const client = {
				getMusicHistory: () =>
					Effect.succeed(
						historyResponse([
							historyShelf("August 5, 2026", [
								historyItem("v1", "First"),
								{},
								historyItem("v2", "Second"),
							]),
							historyShelf("Yesterday", [historyItem("old", "Old")]),
						]),
					),
			};
			const result = yield* buildHistory(client, UTC, "2026-08-05T12:00:00.000Z");
			expect(result).toEqual({
				isOff: false,
				videoIds: ["v1", "v2", "old"],
				songs: [
					{ videoId: "v1", title: "First" },
					{ videoId: "v2", title: "Second" },
				],
			});
		}),
	);

	it.effect("rejects YouTube Music history when sign-in is required", () =>
		Effect.gen(function* () {
			const client = {
				getMusicHistory: () =>
					Effect.succeed(
						historyResponse([
							{
								itemSectionRenderer: {
									contents: [
										{
											messageRenderer: {
												button: {
													buttonRenderer: {
														navigationEndpoint: { signInEndpoint: { hack: true } },
													},
												},
											},
										},
									],
								},
							},
						]),
					),
			};
			const error = yield* Effect.flip(buildHistory(client, UTC, "2026-08-05T12:00:00.000Z"));
			expect(error).toMatchObject({ reason: { key: "service-failure.refused-cookie" } });
		}),
	);
	it.effect.each([
		{},
		{ contents: { twoColumnBrowseResultsRenderer: {} } },
		historyResponse([{ unknownRenderer: {} }]),
	])("rejects malformed YouTube Music history response %#", (response) =>
		Effect.gen(function* () {
			const client = { getMusicHistory: () => Effect.succeed(response) };
			const error = yield* Effect.flip(buildHistory(client, UTC, "2026-08-05T12:00:00.000Z"));
			expect(error.message).toContain("Unrecognized YouTube Music history");
		}),
	);
	it.effect("returns no songs when today's history shelf is absent", () =>
		Effect.gen(function* () {
			const client = {
				getMusicHistory: () =>
					Effect.succeed(historyResponse([historyShelf("Yesterday", [historyItem("old", "Old")])])),
			};
			const result = yield* buildHistory(client, UTC, "2026-08-05T12:00:00.000Z");
			expect(result).toEqual({ songs: [], isOff: false, videoIds: ["old"] });
		}),
	);
	it.effect("reads a watch history that is off and has no older plays", () =>
		Effect.gen(function* () {
			const client = { getMusicHistory: () => Effect.succeed(historyResponse([historyOffNotice])) };
			const result = yield* buildHistory(client, UTC, "2026-08-05T12:00:00.000Z");
			expect(result).toEqual({ songs: [], isOff: true, videoIds: [] });
		}),
	);

	it.effect("takes no other notice for a watch history that is off", () =>
		Effect.gen(function* () {
			const notice = { musicNotifierShelfRenderer: { buttons: [{ buttonRenderer: {} }] } };
			const client = { getMusicHistory: () => Effect.succeed(historyResponse([notice])) };
			const error = yield* Effect.flip(buildHistory(client, UTC, "2026-08-05T12:00:00.000Z"));
			expect(error.message).toBe("Unrecognized YouTube Music history sections");
		}),
	);
});
