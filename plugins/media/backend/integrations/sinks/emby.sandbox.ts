import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

import { captureSinkRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import { SinkInput, type WebhookDelivery } from "../shared";
import { findEmbyShow } from "./emby-episode";
import { collectMediaServer, type ShowLookupHost } from "./shared";

const definitionSlug = "integration.emby";

export const collectEmby = (
	delivery: WebhookDelivery,
	receivedAt: string,
	host: ShowLookupHost & Pick<ScriptHost, "getCurrentIntegration">,
) =>
	collectMediaServer(
		{ provider: "Emby", database: "tmdb", findShow: (payload) => findEmbyShow(payload, host) },
		delivery,
		receivedAt,
		host,
	);

export default defineOperation({
	input: SinkInput,
	name: "Emby sink",
	slug: definitionSlug,
	output: IntegrationArtifactOutput,
	run: (input, host) =>
		captureSinkRecords(definitionSlug, input, (delivery, receivedAt) =>
			collectEmby(delivery, receivedAt, host),
		),
});
