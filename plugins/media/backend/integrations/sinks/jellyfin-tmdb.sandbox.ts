import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

import { captureSinkRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import { SinkInput, type WebhookDelivery } from "../shared";
import { findJellyfinTmdbShow } from "./jellyfin-episode";
import { collectMediaServer, type ShowLookupHost } from "./shared";

const definitionSlug = "integration.jellyfin-sink-tmdb";

export const collectJellyfinTmdb = (
	delivery: WebhookDelivery,
	receivedAt: string,
	host: ShowLookupHost & Pick<ScriptHost, "getCurrentIntegration">,
) =>
	collectMediaServer(
		{
			database: "tmdb",
			provider: "Jellyfin",
			findShow: (payload) => findJellyfinTmdbShow(payload, host),
		},
		delivery,
		receivedAt,
		host,
	);

export default defineOperation({
	input: SinkInput,
	slug: definitionSlug,
	name: "Jellyfin sink with TMDB",
	output: IntegrationArtifactOutput,
	run: (input, host) =>
		captureSinkRecords(definitionSlug, input, (delivery, receivedAt) =>
			collectJellyfinTmdb(delivery, receivedAt, host),
		),
});
