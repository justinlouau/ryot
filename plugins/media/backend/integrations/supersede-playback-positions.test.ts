import { expect } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import {
	execution,
	hostSuccess,
	integrationRecord,
} from "../../tests/backend/automations/automation-test-utils";
import definition from "./supersede-playback-positions.sandbox";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const superseded = (
	provider: string,
	payloads: ReadonlyArray<
		readonly [id: string, payload: unknown, maximumProgress?: number, minimumProgress?: number]
	>,
	envelope = { after: "", before: "", contentType: "application/json" },
) =>
	Effect.gen(function* () {
		const deliveries = yield* Effect.forEach(
			payloads,
			([id, payload, maximumProgress = 95, minimumProgress = 2]) =>
				Effect.map(encodeJson(payload), (body) => ({
					id,
					maximumProgress,
					minimumProgress,
					contentType: envelope.contentType,
					rawBody: envelope.before + body + envelope.after,
				})),
		);
		const { output } = yield* runSandboxTestScript(
			definition,
			{ deliveries },
			defineSandboxTestHost(definition.manifest, {
				getCurrentIntegration: () => hostSuccess(integrationRecord({ provider })),
			}),
			execution,
		);
		return output.superseded;
	});

const emby = (percent: number) => ({
	User: { Name: "ana" },
	PlaybackInfo: { PositionTicks: percent },
	Item: { Type: "Movie", Name: "A film", RunTimeTicks: 100, ProviderIds: { Tmdb: "7" } },
});

const kodi = (progress: number) => ({ progress, lot: "movie", identifier: "7" });

const plex = (
	viewOffset: number,
	{ user = "ana", event = "media.pause", ...metadata }: Record<string, unknown> = {},
) => ({
	event,
	Account: { title: user },
	Metadata: {
		index: 1,
		viewOffset,
		duration: 100,
		parentIndex: 1,
		type: "episode",
		grandparentTitle: "A show",
		Guid: [{ id: "tmdb://7" }],
		...metadata,
	},
});

const jellyfin = (percent: number, overrides: Record<string, unknown> = {}) => ({
	Name: "Pilot",
	SeasonNumber: 1,
	EpisodeNumber: 1,
	RunTimeTicks: 100,
	ItemType: "Episode",
	SeriesName: "A show",
	NotificationUsername: "ana",
	PlaybackPositionTicks: percent,
	NotificationType: "PlaybackProgress",
	...overrides,
});

it.effect("keeps where someone started and where they are now in each title they play", () =>
	Effect.gen(function* () {
		expect(
			yield* superseded("jellyfin_sink", [
				["one-10", jellyfin(10)],
				["two-10", jellyfin(10, { EpisodeNumber: 2 })],
				["one-11", jellyfin(11)],
				["ben-50", jellyfin(50, { NotificationUsername: "ben" })],
				["one-12", jellyfin(12)],
				["two-11", jellyfin(11, { EpisodeNumber: 2 })],
				["one-13", jellyfin(13)],
			]),
		).toEqual(["one-11", "one-12"]);
	}),
);

it.effect("starts over at a finished title, a jump back and the minimum progress", () =>
	Effect.gen(function* () {
		const stopped = { PlayedToCompletion: true, NotificationType: "PlaybackStop" };
		expect(
			yield* superseded("jellyfin_sink", [
				["first-0", jellyfin(0)],
				["first-1", jellyfin(1)],
				["first-2", jellyfin(2)],
				["first-40", jellyfin(40)],
				["first-90", jellyfin(90)],
				["first-96", jellyfin(96)],
				["first-97", jellyfin(97)],
				["finished", jellyfin(98, stopped)],
				["again-5", jellyfin(5)],
				["again-30", jellyfin(30)],
				["back-20", jellyfin(20)],
				["back-25", jellyfin(25)],
				["back-35", jellyfin(35)],
			]),
		).toEqual(["first-40", "back-25"]);
		expect(
			yield* superseded("jellyfin_sink", [
				["before-10", jellyfin(10)],
				["before-20", jellyfin(20)],
				["marked", jellyfin(20, { NotificationType: "MarkPlayed" })],
				["after-30", jellyfin(30)],
				["after-40", jellyfin(40)],
				["finished", jellyfin(100), 100],
				["finished-again", jellyfin(100), 100],
			]),
		).toEqual([]);
	}),
);

it.effect("judges each position by the limits its own delivery imports with", () =>
	Effect.gen(function* () {
		expect(
			yield* superseded("jellyfin_sink", [
				["start", jellyfin(10), 80],
				["finished", jellyfin(90), 80],
				["later", jellyfin(92), 95],
			]),
		).toEqual([]);
		expect(
			yield* superseded("jellyfin_sink", [
				["too-early", jellyfin(10), 95, 15],
				["start", jellyfin(12), 95, 5],
				["later", jellyfin(13), 95, 5],
			]),
		).toEqual([]);
	}),
);

it.effect("tells titles apart by everything the integration finds them with", () =>
	Effect.gen(function* () {
		const movie = { ItemType: "Movie", Provider_tmdb: "7" };
		const named = { ...movie, Name: "A film" };
		const nameless = { ...movie, Name: undefined };
		expect(
			yield* superseded("jellyfin_sink", [
				["film-10", jellyfin(10, named)],
				["film-20", jellyfin(20, named)],
				["film-5", jellyfin(5, nameless)],
				["film-30", jellyfin(30, named)],
				["show-10", jellyfin(10, { SeriesProvider_tmdb: "101" })],
				["same-name-20", jellyfin(20, { SeriesProvider_tmdb: "202" })],
				["show-30", jellyfin(30, { SeriesProvider_tmdb: "101" })],
			]),
		).toEqual([]);
	}),
);

it.effect("keeps every delivery it cannot read a title and position from", () =>
	Effect.gen(function* () {
		const unnamed = { Name: undefined, SeriesName: undefined };
		const unidentified = { ItemType: "Movie", Provider_tvdb: "7" };
		expect(
			yield* superseded("jellyfin_sink", [
				["text-1", "not a delivery"],
				["text-2", "not a delivery"],
				["text-3", "not a delivery"],
				["unnamed-1", jellyfin(10, unnamed)],
				["unnamed-2", jellyfin(11, unnamed)],
				["unnamed-3", jellyfin(12, unnamed)],
				["film-1", jellyfin(10, unidentified)],
				["film-2", jellyfin(11, unidentified)],
				["film-3", jellyfin(12, unidentified)],
				["song-1", jellyfin(10, { ItemType: "Audio" })],
				["song-2", jellyfin(11, { ItemType: "Audio" })],
				["song-3", jellyfin(12, { ItemType: "Audio" })],
			]),
		).toEqual([]);
		const kodiShow = { lot: "show", progress: 50, identifier: "7" };
		expect(
			yield* superseded("kodi", [
				["one", kodiShow],
				["two", kodiShow],
				["three", kodiShow],
			]),
		).toEqual([]);
	}),
);

it.effect("reads the positions Emby and Kodi send", () =>
	Effect.gen(function* () {
		for (const [provider, position] of [
			["emby", emby],
			["kodi", kodi],
		] as const) {
			expect(
				yield* superseded(provider, [
					["first", position(10)],
					["next", position(11)],
					["last", position(12)],
				]),
			).toEqual(["next"]);
		}
	}),
);

it.effect("reads the positions Plex sends beside a thumbnail, and never skips a scrobble", () =>
	Effect.gen(function* () {
		const film = { type: "movie", Guid: [{ id: "tmdb://8" }] };
		expect(
			yield* superseded(
				"plex_sink",
				[
					["episode-10", plex(10)],
					["film-10", plex(10, film)],
					["episode-20", plex(20, { event: "media.play" })],
					["ben-50", plex(50, { user: "ben" })],
					["next-20", plex(20, { index: 2, Guid: [{ id: "tmdb://9" }] })],
					["episode-30", plex(30)],
					["film-20", plex(20, film)],
					["rated", plex(30, { event: "media.rate" })],
					["episode-40", plex(40, { event: "media.stop" })],
					["film-30", plex(30, film)],
					["scrobbled", plex(41, { event: "media.scrobble" })],
					["again-0", plex(0, { event: "media.play" })],
					["again-50", plex(50)],
				],
				{
					contentType: "multipart/form-data; boundary=abc",
					before: '--abc\r\nContent-Disposition: form-data; name="payload"\r\n\r\n',
					after:
						'\r\n--abc\r\nContent-Disposition: form-data; name="thumb"\r\n\r\nimage\r\n--abc--',
				},
			),
		).toEqual(["episode-20", "episode-30", "film-20"]);
	}),
);
