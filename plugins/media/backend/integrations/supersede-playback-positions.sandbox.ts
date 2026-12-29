import type { IntegrationRecord } from "@ryot-io/plugin-backend-sdk/core";
import {
	supersededDeliveriesSchema,
	waitingDeliveriesSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { kodiPosition } from "./sinks/kodi.sandbox";
import { plexPosition } from "./sinks/plex-playback";
import { mediaServerPosition } from "./sinks/shared";

const encodeTitle = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.Unknown)));

const positionOf = (
	{ provider, providerSpecifics }: Pick<IntegrationRecord, "provider" | "providerSpecifics">,
	delivery: { readonly rawBody: string; readonly contentType: string },
) => {
	if (provider === "kodi") {
		return kodiPosition(delivery.rawBody);
	}
	if (provider === "plex_sink") {
		return plexPosition(delivery);
	}
	return mediaServerPosition(
		provider === "emby"
			? { provider: "Emby", database: "tmdb" }
			: {
					provider: "Jellyfin",
					database: providerSpecifics["metadataProvider"] === "tvdb" ? "tvdb" : "tmdb",
				},
		delivery.rawBody,
	);
};

/**
 * Media servers report a position every few seconds, or at each pause and resume. While someone
 * plays on through a title, only where they started and where they are now matter, so the positions
 * in between are superseded. A finished title, a jump back and crossing the minimum progress each
 * start over.
 */
export default defineOperation({
	input: waitingDeliveriesSchema,
	output: supersededDeliveriesSchema,
	slug: "supersede-playback-positions",
	name: "Supersede playback positions",
	run: ({ deliveries }, host) =>
		Effect.gen(function* () {
			const integration = yield* host.getCurrentIntegration();
			const superseded: string[] = [];
			const stretches = new Map<
				string,
				{ readonly percent: number; readonly counts: boolean; readonly latest: null | string }
			>();
			for (const { id, minimumProgress, maximumProgress, ...delivery } of deliveries) {
				const position = yield* positionOf(integration, delivery).pipe(
					Effect.orElseSucceed(() => null),
				);
				if (position === null) {
					continue;
				}
				const { percent } = position;
				const title = yield* encodeTitle(position.title);
				if (percent >= 100 || percent > maximumProgress) {
					stretches.delete(title);
					continue;
				}
				const counts = percent >= minimumProgress;
				const stretch = stretches.get(title);
				if (stretch === undefined || percent < stretch.percent || counts !== stretch.counts) {
					stretches.set(title, { counts, percent, latest: null });
					continue;
				}
				if (stretch.latest !== null) {
					superseded.push(stretch.latest);
				}
				stretches.set(title, { counts, percent, latest: id });
			}
			return { output: { superseded } };
		}),
});
