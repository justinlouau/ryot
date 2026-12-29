import { expect } from "bun:test";

import { configureApprovedDependencyRuntime } from "@ryot-io/plugin-backend-sdk/dependency-runtime";
import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import {
	emptyYoutubeQueue,
	refusedYoutubePlayer,
	youtubeQueue,
} from "../../tests/backend/youtube-responses";
import youtubeFormats from "./youtube-formats.sandbox";
import youtubeResolution from "./youtube-resolution.sandbox";

configureApprovedDependencyRuntime((operation) => operation());

const YoutubeRequest = Schema.fromJsonString(
	Schema.Struct({ url: Schema.optional(Schema.String), videoId: Schema.optional(Schema.String) }),
);

/** Answers each request by its endpoint and the video it asks for. */
const answering =
	(answer: (endpoint: string, videoId: string) => unknown) =>
	(_method: string, address: string, options?: { readonly body?: string }) =>
		Effect.gen(function* () {
			const { url, videoId } = yield* Schema.decodeEffect(YoutubeRequest)(options?.body ?? "");
			const endpoint = new URL(address).pathname.split("/").at(-1) ?? "";
			return {
				status: 200,
				headers: { "content-type": "application/json" },
				body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
					answer(endpoint, videoId ?? url?.split("/").at(-1) ?? ""),
				),
			};
		}).pipe(Effect.orDie);

const saved = (musicVideoType?: string) => ({
	videoDetails: { title: "Title", ...(musicVideoType ? { musicVideoType } : {}) },
});

const removed = { playabilityStatus: { status: "ERROR" } };

it.live(
	"tells short videos, ordinary ones, running streams, missing and unknown videos apart",
	() =>
		Effect.gen(function* () {
			const lengths = new Map([
				["clip", "0:45"],
				["short", "0:30"],
				["video", "10:00"],
				["live", undefined],
			]);
			const players = new Map<string, unknown>([
				["gone", removed],
				["refused", refusedYoutubePlayer],
				["unlisted", { videoDetails: { title: "Title", lengthSeconds: "600" } }],
			]);
			const { output } = yield* youtubeFormats.run(
				{ externalIds: ["short", "clip", "video", "gone", "live", "unlisted", "refused"] },
				defineSandboxTestHost(youtubeFormats.manifest, {
					httpCall: answering((endpoint, videoId) => {
						if (endpoint === "resolve_url") {
							return {
								endpoint: videoId === "short" ? { reelWatchEndpoint: {} } : { urlEndpoint: {} },
							};
						}
						if (endpoint === "player") {
							return players.get(videoId);
						}
						return lengths.has(videoId)
							? youtubeQueue(videoId, lengths.get(videoId))
							: emptyYoutubeQueue;
					}),
				}),
			);
			expect(output.formats).toEqual([
				["short", { duration: 30, isShort: true }],
				["clip", { duration: 45, isShort: false }],
				["video", { duration: 600, isShort: false }],
				["gone", null],
				["live", { duration: null, isShort: false }],
				["unlisted", { duration: 600, isShort: false }],
			]);
		}),
);

it.live.each(["video-or-music", "video"])(
	"tells the songs of a playlist from its videos when it may hold %s",
	(entitySchemaSlug) =>
		Effect.gen(function* () {
			const { output } = yield* youtubeResolution.run(
				{
					items: ["song", "talk", "podcast", "gone"].map((identifier, index) => ({
						index,
						identifier,
						entitySchemaSlug,
					})),
				},
				defineSandboxTestHost(youtubeResolution.manifest, {
					httpCall: answering(
						(_endpoint, videoId) =>
							new Map([
								["talk", saved()],
								["song", saved("MUSIC_VIDEO_TYPE_ATV")],
								["podcast", saved("MUSIC_VIDEO_TYPE_PODCAST_EPISODE")],
							]).get(videoId) ?? removed,
					),
				}),
			);
			expect(
				output.results.map(({ leftOut, entityRef }) => leftOut ?? entityRef?.providerSlug),
			).toEqual([
				entitySchemaSlug === "video" ? true : "music.youtube-music",
				"video.youtube",
				"video.youtube",
				undefined,
			]);
		}),
);

it.live("sorts a playlist by YouTube Music's queue when YouTube refuses the player", () =>
	Effect.gen(function* () {
		const musicTypes = new Map([
			["song", "MUSIC_VIDEO_TYPE_OMV"],
			["upload", "MUSIC_VIDEO_TYPE_UGC"],
			["podcast", "MUSIC_VIDEO_TYPE_PODCAST_EPISODE"],
		]);
		const { output } = yield* youtubeResolution.run(
			{
				items: ["song", "upload", "podcast", "private"].map((identifier, index) => ({
					index,
					identifier,
					entitySchemaSlug: "video-or-music",
				})),
			},
			defineSandboxTestHost(youtubeResolution.manifest, {
				httpCall: answering((endpoint, videoId) => {
					if (endpoint === "player") {
						return refusedYoutubePlayer;
					}
					return musicTypes.has(videoId)
						? youtubeQueue(videoId, "3:00", musicTypes.get(videoId))
						: emptyYoutubeQueue;
				}),
			}),
		);
		expect(output.results.map(({ entityRef }) => entityRef?.providerSlug)).toEqual([
			"music.youtube-music",
			"video.youtube",
			"video.youtube",
			undefined,
		]);
	}),
);
