import { asRecord } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../../shared/messages.generated";
import {
	emptyResult,
	failureResult,
	jsonRecord,
	progressPercent,
	showEpisodeRef,
	textValue,
} from "../shared";
import type { PlaybackPosition } from "./shared";

const provider = "Plex";

type PlexDelivery = { readonly rawBody: string; readonly contentType: string };

const invalidPayload = () =>
	failureResult(catalogMessage("integration.webhook.invalid-payload", { provider }));

const multipartPayload = ({ rawBody, contentType }: PlexDelivery) => {
	if (contentType.split(";")[0]?.trim().toLowerCase() !== "multipart/form-data") {
		return rawBody;
	}
	const boundary = contentType
		.match(/boundary=(?:"([^"]+)"|([^;]+))/i)
		?.slice(1)
		.find(Boolean)
		?.trim();
	if (!boundary) {
		return null;
	}
	for (const section of rawBody.split(`--${boundary}`)) {
		const [headers, ...parts] = section.split(/\r?\n\r?\n/);
		if (headers?.includes('name="payload"')) {
			return parts
				.join("\n\n")
				.replace(/\r?\n--$/, "")
				.trim();
		}
	}
	return null;
};

/** The payload of a delivery, or the failure of one that carries none. */
export const readPlexPayload = (delivery: PlexDelivery) => {
	const body = multipartPayload(delivery);
	return body === null
		? Effect.fail(invalidPayload())
		: Effect.try({ catch: invalidPayload, try: () => jsonRecord(body) });
};

type PlexPayload = ReturnType<typeof jsonRecord>;

export const plexUser = (payload: PlexPayload) => asRecord(payload["Account"])?.["title"];

/** The play a payload reports, or the result of a payload that reports none. */
export const readPlexPlayback = (payload: PlexPayload) => {
	const eventName = textValue(payload["event"]);
	if (!eventName) {
		return invalidPayload();
	}
	const event = eventName.toLowerCase().replace(/^media\./, "");
	if (!["play", "stop", "pause", "resume", "scrobble"].includes(event)) {
		return emptyResult();
	}
	const metadata = asRecord(payload["Metadata"]);
	if (!metadata) {
		return invalidPayload();
	}
	if (metadata["viewOffset"] == null && !["play", "scrobble"].includes(event)) {
		return emptyResult();
	}
	let lot: null | "show" | "movie" = null;
	if (metadata["type"] === "episode" || metadata["librarySectionType"] === "show") {
		lot = "show";
	}
	if (metadata["type"] === "movie" || metadata["librarySectionType"] === "movie") {
		lot = "movie";
	}
	if (!lot) {
		return failureResult(catalogMessage("integration.webhook.unsupported-media", { provider }));
	}
	let percent = progressPercent(Number(metadata["viewOffset"]), Number(metadata["duration"]));
	if (event === "scrobble") {
		percent = 100;
	} else if (event === "play" && metadata["viewOffset"] == null) {
		percent = 0;
	}
	if (percent === undefined) {
		return failureResult(catalogMessage("integration.webhook.missing-timing", { provider }));
	}
	const guids = Array.isArray(metadata["Guid"])
		? metadata["Guid"].flatMap((value) => {
				const guid = typeof value === "string" ? value : asRecord(value)?.["id"];
				return typeof guid === "string" ? [guid] : [];
			})
		: [];
	const guidId = (prefix: string) =>
		guids.map((guid) => guid.match(new RegExp(`^${prefix}://(\\w+)`, "i"))?.[1]).find(Boolean);
	const id = guidId("tmdb") ?? textValue(metadata["Provider_tmdb"]);
	if (!id) {
		return failureResult(
			catalogMessage("integration.webhook.missing-identifier", { provider, database: "TMDB" }),
		);
	}
	const label = textValue(metadata["title"]) ?? id;
	if (lot === "movie") {
		return { id, lot, label, percent };
	}
	const locator = showEpisodeRef(Number(metadata["parentIndex"]), Number(metadata["index"]));
	if (!locator) {
		return failureResult(catalogMessage("integration.webhook.missing-episode", { provider }));
	}
	const seriesName = textValue(metadata["grandparentTitle"]);
	const externalIds = (
		[
			["imdb", "imdb_id"],
			["tvdb", "tvdb_id"],
		] as const
	).flatMap(([prefix, source]) => {
		const externalId = guidId(prefix);
		return externalId ? [[externalId, source] as const] : [];
	});
	return {
		lot,
		percent,
		locator,
		label: seriesName ?? label,
		episode: { seriesName, externalIds, episodeId: id, seasonNumber: locator.seasonNumber },
	};
};

/** The position a delivery reports, or null when it names no title the sink could record. */
export const plexPosition = (delivery: PlexDelivery) =>
	readPlexPayload(delivery).pipe(
		Effect.map((payload): null | PlaybackPosition => {
			const playback = readPlexPlayback(payload);
			if (!("lot" in playback)) {
				return null;
			}
			const title = playback.lot === "movie" ? [playback.id] : [playback.episode, playback.locator];
			return { percent: playback.percent, title: [playback.lot, ...title, plexUser(payload)] };
		}),
		Effect.orElseSucceed(() => null),
	);
