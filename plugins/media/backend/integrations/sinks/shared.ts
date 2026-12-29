import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { asRecord } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../../shared/messages.generated";
import {
	emptyResult,
	failureResult,
	firstPathText,
	nestedNumber,
	nestedString,
	pathValue,
	progressPercent,
	progressResult,
	showEpisodeRef,
	textValue,
	truthy,
	type WebhookDelivery,
} from "../shared";

export type ShowLookupHost = Pick<
	ScriptHost,
	"log" | "httpCall" | "getCachedValue" | "setCachedValue" | "getPluginConfig"
>;

/** Looks a show up once a day, remembering that there is none only when `rememberMiss` is set. */
export const cachedShow = Effect.fnUntraced(function* <Failure>(
	host: Pick<ScriptHost, "getCachedValue" | "setCachedValue">,
	cacheKey: string,
	rememberMiss: boolean,
	lookup: () => Effect.Effect<null | string | undefined, Failure>,
) {
	const cached = asRecord(
		yield* host.getCachedValue(cacheKey).pipe(Effect.orElseSucceed(() => null)),
	);
	const cachedId = textValue(cached?.["showId"]);
	if (cachedId || (cached && rememberMiss)) {
		return cachedId;
	}
	const showId = yield* lookup();
	if (rememberMiss || showId) {
		yield* host
			.setCachedValue(cacheKey, { showId: showId ?? null }, 24 * 60 * 60)
			.pipe(Effect.ignore);
	}
	return showId ?? undefined;
});

const officialJellyfinEvents = new Set([
	"markplayed",
	"playbackstop",
	"playbackstart",
	"playbackprogress",
]);

const jellyfinCompletion = (payload: unknown) => {
	const notificationType = nestedString(payload, ["NotificationType"])?.toLowerCase();
	const event = notificationType ?? nestedString(payload, ["Event"])?.toLowerCase();
	const ignored =
		notificationType === undefined
			? event === "markunplayed"
			: !officialJellyfinEvents.has(notificationType);
	if (ignored) {
		return null;
	}
	return (
		event === "markplayed" ||
		truthy(pathValue(payload, ["PlayedToCompletion"])) ||
		truthy(pathValue(payload, ["Item", "PlayedToCompletion"]))
	);
};

/** How far someone got in the title that `title` identifies among an integration's deliveries. */
export type PlaybackPosition = { readonly percent: number; readonly title: readonly unknown[] };

type MediaServerProvider = "Emby" | "Jellyfin";

type MediaServer = {
	readonly database: "tmdb" | "tvdb";
	readonly provider: MediaServerProvider;
	readonly findShow: (
		payload: unknown,
	) => Effect.Effect<string | undefined, { readonly message: string }>;
};

const mediaServerUser = (payload: unknown) =>
	firstPathText(payload, [["NotificationUsername"], ["Username"], ["User", "Name"]]);

const movieId = (payload: unknown, database: MediaServer["database"]) =>
	nestedString(payload, [`Provider_${database}`, database]);

const mediaServerLabel = (payload: unknown, lot: "show" | "movie") =>
	nestedString(payload, lot === "show" ? ["SeriesName", "Name", "Title"] : ["Name", "Title"]);

/** The play a payload reports, or the result of a payload that reports none. */
const readPlayback = (provider: MediaServerProvider, payload: unknown) => {
	const completed = provider === "Jellyfin" ? jellyfinCompletion(payload) : false;
	if (completed === null) {
		return emptyResult();
	}
	const itemType = (
		firstPathText(payload, [["ItemType"], ["Item", "Type"]]) ??
		(provider === "Emby" ? nestedString(payload, ["ItemType", "Type", "MediaType"]) : undefined)
	)?.toLowerCase();
	if (itemType !== "movie" && itemType !== "episode") {
		return provider === "Jellyfin"
			? emptyResult()
			: failureResult(catalogMessage("integration.webhook.unsupported-media", { provider }));
	}
	const percent = completed
		? 100
		: progressPercent(
				nestedNumber(
					payload,
					provider === "Jellyfin" ? ["PlaybackPositionTicks", "PositionTicks"] : ["PositionTicks"],
				),
				nestedNumber(payload, ["RunTimeTicks"]),
			);
	if (percent === undefined) {
		return failureResult(catalogMessage("integration.webhook.missing-timing", { provider }));
	}
	if (itemType === "movie") {
		return { percent, lot: "movie" as const };
	}
	const episode = showEpisodeRef(
		nestedNumber(payload, [
			"ParentIndexNumber",
			"SeasonNumber",
			"SeasonNumber00",
			"SeasonNumber000",
		]),
		nestedNumber(payload, ["IndexNumber", "EpisodeNumber", "EpisodeNumber00", "EpisodeNumber000"]),
	);
	return episode
		? { percent, episode, lot: "show" as const }
		: failureResult(catalogMessage("integration.webhook.missing-episode", { provider }));
};

const decodePayload = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

/** Everything a payload may name its show by, or null when it names none. */
const showIdentity = (payload: unknown) => {
	const names = [
		mediaServerLabel(payload, "show"),
		firstPathText(payload, [["ItemId"], ["Item", "Id"]]),
		...[
			["ProviderIds"],
			["SeriesProviderIds"],
			["Item", "ProviderIds"],
			["Series", "ProviderIds"],
			["Item", "SeriesProviderIds"],
		].map((path) => asRecord(pathValue(payload, path)) ?? undefined),
		...["tmdb", "tvdb", "imdb"].flatMap((database) => [
			nestedString(payload, [`Provider_${database}`, database]),
			nestedString(payload, [`SeriesProvider_${database}`, `SeriesProvider${database}`]),
		]),
	];
	return names.some((name) => name !== undefined) ? names : null;
};

/** The position a delivery reports, or null when it names no title the sink could record. */
export const mediaServerPosition = (
	{ provider, database }: Pick<MediaServer, "database" | "provider">,
	rawBody: string,
) =>
	decodePayload(rawBody).pipe(
		Effect.map((payload): null | PlaybackPosition => {
			const playback = readPlayback(provider, payload);
			if (!("lot" in playback)) {
				return null;
			}
			const { lot, percent, episode } = playback;
			const identity =
				lot === "show" ? showIdentity(payload) : (movieId(payload, database) ?? null);
			return identity === null
				? null
				: { percent, title: [lot, identity, episode, mediaServerUser(payload)] };
		}),
	);

export const parseMediaServer = (
	{ database, findShow, provider }: MediaServer,
	rawBody: string,
	integrationSpecifics: unknown,
	occurredAt: string,
) =>
	decodePayload(rawBody).pipe(
		Effect.flatMap((payload) =>
			Effect.gen(function* () {
				const settings = asRecord(integrationSpecifics);
				const configuredUsername =
					typeof settings?.["username"] === "string" ? settings["username"].trim() : "";
				if (
					provider === "Jellyfin" &&
					configuredUsername &&
					mediaServerUser(payload) !== configuredUsername
				) {
					return emptyResult();
				}
				const playback = readPlayback(provider, payload);
				if (!("lot" in playback)) {
					return playback;
				}
				const { lot, percent, episode } = playback;
				const id =
					lot === "show"
						? yield* findShow(payload).pipe(
								Effect.orElseSucceed(() =>
									failureResult(
										catalogMessage("integration.webhook.lookup-failed", {
											provider,
											database: database.toUpperCase(),
										}),
										"provider_resolution",
									),
								),
							)
						: movieId(payload, database);
				if (typeof id === "object") {
					return id;
				}
				if (!id) {
					return failureResult(
						provider === "Emby" && lot === "show"
							? catalogMessage("integration.webhook.lookup-failed", { provider, database: "TMDB" })
							: catalogMessage("integration.webhook.missing-identifier", {
									provider,
									database: database.toUpperCase(),
								}),
						lot === "show" ? "provider_resolution" : "input_transformation",
					);
				}
				return progressResult({
					lot,
					episode,
					database,
					occurredAt,
					externalId: id,
					consumedOn: provider,
					progressPercent: percent,
					label: mediaServerLabel(payload, lot) ?? id,
				});
			}),
		),
		Effect.orElseSucceed(() =>
			failureResult(catalogMessage("integration.webhook.invalid-payload", { provider })),
		),
	);

export const collectMediaServer = Effect.fnUntraced(function* (
	server: MediaServer,
	{ rawBody }: WebhookDelivery,
	receivedAt: string,
	host: Pick<ScriptHost, "getCurrentIntegration">,
) {
	const { providerSpecifics } = yield* host.getCurrentIntegration();
	return yield* parseMediaServer(server, rawBody, providerSpecifics, receivedAt);
});
