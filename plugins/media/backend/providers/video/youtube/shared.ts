import type {
	ProviderDetailsInput,
	ProviderSearchInput,
} from "@ryot-io/plugin-backend-sdk/provider";
import { asArray, asRecord, numberValue, stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { MediaSandboxError } from "../../../lib/failures";
import { mediaGenreGroups } from "../../../lib/media-genres";
import { normalizePlainDescription } from "../../../lib/plain-description";
import { parsePublishYear } from "../../../lib/publish-date";
import type { UnknownRecord } from "../../../lib/records";
import { remoteImages } from "../../../lib/remote-images";
import { mediaTranslationResult } from "../../../lib/translation-result";
import {
	clockLength,
	getBestThumbnailUrl,
	isYoutubeHost,
	linkedUrl,
	nodeText,
	nodeTitle,
	requestYoutube,
	searchYoutube,
	type YoutubeActions,
	youtubeCreatorCredit,
	youtubeLinkPage,
	youtubeLockupVideo,
	youtubeSearchItem,
} from "../../../lib/vendors/youtube";
import { describedChapters } from "./chapters";

type VideoClient = YoutubeActions & {
	readonly search: (query: string, filters: { readonly type: "video" }) => Promise<unknown>;
};

const VIDEO_ID = /^[\w-]{11}$/;
const VIDEO_PATH = /^\/(?:embed|live|shorts|v)\/([^/]+)/;

const videoIdIn = (url: URL) => {
	const host = url.hostname.toLowerCase();
	if (host === "youtu.be") {
		return url.pathname.slice(1);
	}
	return isYoutubeHost(host)
		? (VIDEO_PATH.exec(url.pathname)?.[1] ?? url.searchParams.get("v"))
		: null;
};

/** The video a pasted link points to, or null when the text is something to search for. */
export const linkedVideoId = (text: string) => {
	const url = linkedUrl(text);
	const id = url === null ? null : videoIdIn(url);
	return id !== null && VIDEO_ID.test(id) ? id : null;
};

const videoCreator = ({ creator }: VideoFacts) => ({
	direction: "incoming" as const,
	synchronization: "authoritative" as const,
	coverage: { status: "complete" as const },
	relationshipSchemaSlug: youtubeCreatorCredit.relationshipSchemaSlug,
	entities:
		creator.name === null || creator.externalId === null
			? []
			: [
					{
						name: creator.name,
						externalId: creator.externalId,
						providerSlug: "person.youtube",
						relationshipProperties: youtubeCreatorCredit.relationshipProperties,
					},
				],
});

const videoUrl = (externalId: string) => `https://www.youtube.com/watch?v=${externalId}`;

type VideoFacts = {
	readonly title: string;
	readonly tags: readonly string[];
	readonly category: null | string;
	readonly duration: null | number;
	readonly imageUrl: null | string;
	readonly likeCount: null | number;
	readonly viewCount: null | number;
	readonly description: null | string;
	readonly publishDate: null | string;
	readonly creator: { readonly name: null | string; readonly externalId: null | string };
};

const wholeNumber = (value: unknown) => {
	const text = stringValue(value);
	const number = Number(text);
	return text !== null && Number.isSafeInteger(number) && number >= 0 ? number : null;
};

/** The number in a sentence such as "1,850,605,929 views". */
const countIn = (text: null | string) =>
	wholeNumber(/\d[\d,]*/.exec(text ?? "")?.[0].replaceAll(",", ""));

const playerFacts = (player: null | UnknownRecord): null | VideoFacts => {
	const video = asRecord(player?.["videoDetails"]);
	const title = stringValue(video?.["title"]);
	if (video === null || title === null) {
		return null;
	}
	const listing = asRecord(asRecord(player?.["microformat"])?.["playerMicroformatRenderer"]);
	const isLive = asRecord(listing?.["liveBroadcastDetails"])?.["isLiveNow"] === true;
	const seconds = wholeNumber(video["lengthSeconds"]);
	return {
		title,
		viewCount: wholeNumber(video["viewCount"]),
		category: stringValue(listing?.["category"]),
		likeCount: wholeNumber(listing?.["likeCount"]),
		duration: isLive || seconds === 0 ? null : seconds,
		description: stringValue(video["shortDescription"]),
		tags: asArray(video["keywords"]).flatMap((tag) => stringValue(tag) ?? []),
		creator: { name: stringValue(video["author"]), externalId: stringValue(video["channelId"]) },
		publishDate:
			/^\d{4}-\d{2}-\d{2}/.exec(stringValue(listing?.["publishDate"]) ?? "")?.[0] ?? null,
		imageUrl: getBestThumbnailUrl(
			[video, listing].flatMap((source) =>
				asArray(asRecord(source?.["thumbnail"])?.["thumbnails"]),
			),
		),
	};
};

/** YouTube answers a blocked server this way too, so only an outright error means the video is gone. */
const isGone = (player: null | UnknownRecord) =>
	asRecord(player?.["playabilityStatus"])?.["status"] === "ERROR";

const videoPage = Effect.fn(function* (client: YoutubeActions, externalId: string) {
	const response = yield* requestYoutube(client, "/next", { videoId: externalId });
	return asRecord(asRecord(response?.["contents"])?.["twoColumnWatchNextResults"]);
});

/** What YouTube Music would play for a video, or null when it is gone or not on YouTube Music. */
const queuedVideo = Effect.fn(function* (client: YoutubeActions, externalId: string) {
	const response = yield* requestYoutube(client, "/next", { videoId: externalId }, "YTMUSIC");
	const page = asRecord(
		asRecord(response?.["contents"])?.["singleColumnMusicWatchNextResultsRenderer"],
	);
	const tabs = asRecord(asRecord(page?.["tabbedRenderer"])?.["watchNextTabbedResultsRenderer"])?.[
		"tabs"
	];
	const tab = asRecord(asRecord(asArray(tabs)[0])?.["tabRenderer"]);
	const queue = asRecord(asRecord(tab?.["content"])?.["musicQueueRenderer"]);
	if (queue === null) {
		return yield* new MediaSandboxError({ message: "Unrecognized YouTube Music queue response" });
	}
	const item = asArray(
		asRecord(asRecord(queue["content"])?.["playlistPanelRenderer"])?.["contents"],
	)
		.map((entry) => asRecord(asRecord(entry)?.["playlistPanelVideoRenderer"]))
		.find((entry) => entry?.["videoId"] === externalId);
	if (!item) {
		return null;
	}
	const endpoint = asRecord(asRecord(item["navigationEndpoint"])?.["watchEndpoint"]);
	const music = asRecord(
		asRecord(endpoint?.["watchEndpointMusicSupportedConfigs"])?.["watchEndpointMusicConfig"],
	);
	return {
		title: nodeTitle(item["title"]),
		musicType: stringValue(music?.["musicVideoType"]),
		duration: clockLength(nodeTitle(item["lengthText"])),
		imageUrl: getBestThumbnailUrl(asRecord(item["thumbnail"])?.["thumbnails"]),
	};
});

const PAGE_DATE = /([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/;
const MONTHS = "JanFebMarAprMayJunJulAugSepOctNovDec";

/** The day in a line such as "Premiered Aug 3, 2021", or null for one such as "Streamed 2 hours ago". */
const pageDate = (line: string) => {
	const [, month = "", day = "", year] = PAGE_DATE.exec(line) ?? [];
	const monthNumber = MONTHS.indexOf(month) / 3 + 1;
	return year === undefined || !Number.isInteger(monthNumber) || monthNumber < 1
		? null
		: `${year}-${String(monthNumber).padStart(2, "0")}-${day.padStart(2, "0")}`;
};

/** YouTube rounds the count it shows, but reads the whole one out to screen readers. */
const pageLikes = (primary: UnknownRecord) => {
	const buttons = asRecord(asRecord(primary["videoActions"])?.["menuRenderer"])?.[
		"topLevelButtons"
	];
	const likes = asArray(buttons)
		.map((button) => asRecord(asRecord(button)?.["segmentedLikeDislikeButtonViewModel"]))
		.find((button) => button !== null);
	const like = asRecord(asRecord(likes?.["likeButtonViewModel"])?.["likeButtonViewModel"]);
	const toggle = asRecord(asRecord(like?.["toggleButtonViewModel"])?.["toggleButtonViewModel"]);
	const button = asRecord(asRecord(toggle?.["defaultButtonViewModel"])?.["buttonViewModel"]);
	return countIn(stringValue(button?.["accessibilityText"]));
};

/** The page shortens the links of a description, or shows a name instead, and keeps the address apart. */
const pageDescription = (secondary: null | UnknownRecord) => {
	const description = asRecord(secondary?.["attributedDescription"]);
	const text = description?.["content"];
	if (typeof text !== "string") {
		return null;
	}
	let end = 0;
	let written = "";
	for (const run of asArray(description?.["commandRuns"]).map(asRecord)) {
		const start = numberValue(run?.["startIndex"]);
		const length = numberValue(run?.["length"]);
		const command = asRecord(asRecord(run?.["onTap"])?.["innertubeCommand"]);
		const address = stringValue(asRecord(command?.["urlEndpoint"])?.["url"]);
		if (start === null || length === null || address === null || !URL.canParse(address)) {
			continue;
		}
		written += text.slice(end, start) + (new URL(address).searchParams.get("q") ?? address);
		end = start + length;
	}
	return stringValue(written + text.slice(end));
};

/** The same facts from the pages YouTube still shows a server it refuses the player. */
const pageFacts = Effect.fn(function* (
	client: YoutubeActions,
	externalId: string,
	page: null | UnknownRecord,
) {
	if (page === null) {
		return yield* new MediaSandboxError({ message: "Unrecognized YouTube video page" });
	}
	const contents = asArray(asRecord(asRecord(page["results"])?.["results"])?.["contents"]);
	const section = (name: string) =>
		contents.map((entry) => asRecord(asRecord(entry)?.[name])).find((entry) => entry !== null) ??
		null;
	const primary = section("videoPrimaryInfoRenderer");
	const secondary = section("videoSecondaryInfoRenderer");
	if (primary === null) {
		return null;
	}
	const title = nodeText(primary["title"]);
	if (title === null) {
		return yield* new MediaSandboxError({ message: "Unrecognized YouTube video title" });
	}
	const views = asRecord(asRecord(primary["viewCount"])?.["videoViewCountRenderer"]);
	const owner = asRecord(asRecord(secondary?.["owner"])?.["videoOwnerRenderer"]);
	const channel = asRecord(asRecord(owner?.["navigationEndpoint"])?.["browseEndpoint"]);
	const queued = yield* queuedVideo(client, externalId);
	const facts: VideoFacts = {
		title,
		tags: [],
		category: null,
		likeCount: pageLikes(primary),
		imageUrl: queued?.imageUrl ?? null,
		duration: queued?.duration ?? null,
		description: pageDescription(secondary),
		publishDate: pageDate(nodeTitle(primary["dateText"])),
		// A running stream shows how many people watch it right now instead.
		viewCount: views?.["isLive"] === true ? null : countIn(nodeTitle(views?.["viewCount"])),
		creator: { name: nodeText(owner?.["title"]), externalId: stringValue(channel?.["browseId"]) },
	};
	return facts;
});

/** Everything YouTube says about a video, or null when it is gone. */
const readVideo = Effect.fn(function* (
	client: YoutubeActions,
	externalId: string,
	page: ReturnType<typeof videoPage> = videoPage(client, externalId),
) {
	const player = yield* requestYoutube(client, "/player", { videoId: externalId });
	const facts = playerFacts(player);
	return facts !== null || isGone(player)
		? facts
		: yield* pageFacts(client, externalId, yield* page);
});

const existingVideo = (...input: Parameters<typeof readVideo>) =>
	readVideo(...input).pipe(
		Effect.filterOrFail(
			(video): video is VideoFacts => video !== null,
			() => new MediaSandboxError({ message: `YouTube video not found: ${input[1]}` }),
		),
	);

/** Shorts last up to three minutes, and the queue may round a length up by a second. */
const LONGEST_SHORT_SECONDS = 181;

/**
 * How long a video is and whether YouTube shows it as a Short, or null when it is gone. Undefined when
 * YouTube Music doesn't play the video and YouTube refuses to say more. Takes up to three requests.
 */
export const readVideoFormat = Effect.fn(function* (client: YoutubeActions, externalId: string) {
	let video: null | Pick<VideoFacts, "duration"> = yield* queuedVideo(client, externalId);
	if (video === null) {
		const player = yield* requestYoutube(client, "/player", { videoId: externalId });
		video = playerFacts(player);
		if (video === null) {
			return isGone(player) ? null : undefined;
		}
	}
	const { duration } = video;
	if (duration === null || duration > LONGEST_SHORT_SECONDS) {
		return { duration, isShort: false };
	}
	const shortLink = `https://www.youtube.com/shorts/${externalId}`;
	const target = yield* requestYoutube(client, "/navigation/resolve_url", { url: shortLink });
	const isShort = asRecord(asRecord(target?.["endpoint"])?.["reelWatchEndpoint"]) !== null;
	return { isShort, duration };
});

/** What YouTube Music plays as a podcast rather than a song. */
const PODCAST = "MUSIC_VIDEO_TYPE_PODCAST_EPISODE";
/** What the queue calls any upload that is not an official one, whether or not it is a song. */
const UPLOAD = "MUSIC_VIDEO_TYPE_UGC";

/** A video's title and whether YouTube Music plays it as a song, or null when it is gone. */
export const readSavedVideo = Effect.fn(function* (client: YoutubeActions, externalId: string) {
	const player = yield* requestYoutube(client, "/player", { videoId: externalId }, "YTMUSIC");
	const video = asRecord(player?.["videoDetails"]);
	const title = stringValue(video?.["title"]);
	if (title !== null) {
		const musicType = stringValue(video?.["musicVideoType"]);
		return { title, isSong: musicType !== null && musicType !== PODCAST };
	}
	const queued = isGone(player) ? null : yield* queuedVideo(client, externalId);
	return (
		queued && {
			title: queued.title,
			isSong:
				queued.musicType !== null && queued.musicType !== PODCAST && queued.musicType !== UPLOAD,
		}
	);
});

const searchItem = (video: null | UnknownRecord) =>
	youtubeSearchItem({
		externalId: stringValue(video?.["video_id"]),
		imageUrl: getBestThumbnailUrl(video?.["thumbnails"]),
		title: stringValue(asRecord(video?.["title"])?.["text"]),
		metadata: [
			stringValue(asRecord(video?.["author"])?.["name"]),
			stringValue(asRecord(video?.["length_text"])?.["text"]),
		],
	});

export const buildVideoSearch = (
	client: VideoClient,
	input: Pick<ProviderSearchInput, "page" | "query" | "pageSize">,
) => {
	const externalId = linkedVideoId(input.query);
	return externalId === null
		? searchYoutube(input, () => client.search(input.query, { type: "video" }), searchItem)
		: readVideo(client, externalId).pipe(
				Effect.map((video) =>
					youtubeLinkPage(
						video === null
							? []
							: youtubeSearchItem({
									externalId,
									title: video.title,
									imageUrl: video.imageUrl,
									metadata: [video.creator.name],
								}),
					),
				),
			);
};

const relatedVideos = (page: null | UnknownRecord) => {
	const listing = asRecord(asRecord(page?.["secondaryResults"])?.["secondaryResults"]);
	const results = listing?.["results"];
	return {
		direction: "outgoing" as const,
		synchronization: "authoritative" as const,
		relationshipSchemaSlug: "media-suggestion",
		coverage: Array.isArray(results)
			? { status: "complete" as const }
			: { status: "source-limited" as const, reason: "YouTube listed no related videos" },
		entities: asArray(results)
			.flatMap((result) => youtubeLockupVideo(result) ?? [])
			.map(({ name, externalId }) => ({ name, externalId, providerSlug: "video.youtube" })),
	};
};

export const buildVideoDetails = Effect.fn(function* (
	client: YoutubeActions,
	{ level, externalId }: Pick<ProviderDetailsInput, "level" | "externalId">,
) {
	const page = yield* Effect.cached(videoPage(client, externalId));
	const video = yield* existingVideo(client, externalId, page);
	const { category, imageUrl, publishDate, description } = video;
	return {
		name: video.title,
		relatedEntityGroups: [
			videoCreator(video),
			...mediaGenreGroups("video", category === null ? null : [category]),
			...(level === "base" ? [] : [relatedVideos(yield* page)]),
		],
		properties: {
			publishDate,
			tags: video.tags,
			duration: video.duration,
			likeCount: video.likeCount,
			viewCount: video.viewCount,
			sourceUrl: videoUrl(externalId),
			creatorName: video.creator.name,
			publishYear: parsePublishYear(publishDate),
			description: normalizePlainDescription(description),
			images: remoteImages([imageUrl, "cover", externalId]),
			chapters: describedChapters(description ?? "").map(({ name, startSeconds }) => ({
				name,
				startSeconds,
				url: `${videoUrl(externalId)}&t=${startSeconds}s`,
			})),
		},
	};
});

export const buildVideoTranslate = (client: YoutubeActions, externalId: string) =>
	existingVideo(client, externalId).pipe(
		Effect.map((video) =>
			mediaTranslationResult(video.title, normalizePlainDescription(video.description), null),
		),
	);
