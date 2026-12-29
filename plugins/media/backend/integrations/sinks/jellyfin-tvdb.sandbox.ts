import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

import { captureSinkRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import { SinkInput, type WebhookDelivery } from "../shared";
import { findJellyfinTvdbShow } from "./jellyfin-episode";
import { collectMediaServer, type ShowLookupHost } from "./shared";

const definitionSlug = "integration.jellyfin-sink-tvdb";

export const collectJellyfinTvdb = (
	delivery: WebhookDelivery,
	receivedAt: string,
	host: ShowLookupHost & Pick<ScriptHost, "getCurrentIntegration">,
) =>
	collectMediaServer(
		{
			database: "tvdb",
			provider: "Jellyfin",
			findShow: (payload) => findJellyfinTvdbShow(payload, host),
		},
		delivery,
		receivedAt,
		host,
	);

export default defineOperation({
	input: SinkInput,
	slug: definitionSlug,
	name: "Jellyfin sink with TVDB",
	output: IntegrationArtifactOutput,
	run: (input, host) =>
		captureSinkRecords(definitionSlug, input, (delivery, receivedAt) =>
			collectJellyfinTvdb(delivery, receivedAt, host),
		),
});
