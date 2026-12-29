import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../../shared/messages.generated";
import { captureSinkRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import {
	failureResult,
	progressResult,
	showEpisodeRef,
	SinkInput,
	type WebhookDelivery,
} from "../shared";
import type { PlaybackPosition } from "./shared";

const definitionSlug = "integration.kodi";

const provider = "Kodi";

const EpisodeCoordinate = Schema.optionalKey(Schema.NullOr(Schema.Finite));

const PlaybackPayload = Schema.Struct({
	progress: Schema.Finite,
	show_season_number: EpisodeCoordinate,
	show_episode_number: EpisodeCoordinate,
	lot: Schema.Literals(["movie", "show"]),
	identifier: Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Finite]))),
});

const decodePlayback = Schema.decodeEffect(Schema.fromJsonString(PlaybackPayload));

/** The play a payload reports, or the failure of a payload that reports none. */
const readPlayback = (payload: typeof PlaybackPayload.Type) => {
	const { lot, progress } = payload;
	const id = String(payload.identifier ?? "").trim();
	if (!id) {
		return failureResult(
			catalogMessage("integration.webhook.missing-identifier", { provider, database: "TMDB" }),
		);
	}
	const episode =
		lot === "show"
			? showEpisodeRef(
					payload.show_season_number ?? undefined,
					payload.show_episode_number ?? undefined,
				)
			: undefined;
	return lot === "show" && !episode
		? failureResult(catalogMessage("integration.webhook.missing-episode", { provider }))
		: { id, lot, episode, progress };
};

/** The position a delivery reports, or null when it names no title. */
export const kodiPosition = (rawBody: string) =>
	decodePlayback(rawBody).pipe(
		Effect.map((payload): null | PlaybackPosition => {
			const playback = readPlayback(payload);
			return "id" in playback
				? { percent: playback.progress, title: [playback.id, playback.lot, playback.episode] }
				: null;
		}),
	);

export const parseKodi = (rawBody: string, occurredAt: string) =>
	decodePlayback(rawBody).pipe(
		Effect.map((payload) => {
			const playback = readPlayback(payload);
			return "id" in playback
				? progressResult({
						occurredAt,
						lot: playback.lot,
						consumedOn: provider,
						externalId: playback.id,
						episode: playback.episode,
						progressPercent: playback.progress,
					})
				: playback;
		}),
		Effect.orElseSucceed(() =>
			failureResult(catalogMessage("integration.webhook.invalid-payload", { provider })),
		),
	);

export const collectKodi = ({ rawBody }: WebhookDelivery, receivedAt: string) =>
	parseKodi(rawBody, receivedAt);

export default defineOperation({
	input: SinkInput,
	name: "Kodi sink",
	slug: definitionSlug,
	output: IntegrationArtifactOutput,
	run: (input) => captureSinkRecords(definitionSlug, input, collectKodi),
});
