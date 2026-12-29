import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import {
	preparedDeliverySchema,
	receivedDeliverySchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { createMediaImportChunk } from "../imports/chunks";
import { normalizeMediaRecords } from "../imports/collection";
import { episodeLookups, finalizeMediaGroups } from "../imports/finalize";
import { addRecordGroup } from "../imports/groups";
import { admitIntegrationProgress } from "../imports/integration-progress";
import type { MediaImportBatchEntityGroup, MediaImportFailure } from "../imports/schemas";
import { sourceFailureIssue } from "../imports/source-failure";
import { storedTitle } from "../imports/stored-title";
import { resolveEpisodes } from "../lib/episode-resolution";
import { MediaSandboxError } from "../lib/failures";
import type { WebhookDelivery } from "./shared";
import { collectEmby } from "./sinks/emby.sandbox";
import { collectJellyfinTmdb } from "./sinks/jellyfin-tmdb.sandbox";
import { collectJellyfinTvdb } from "./sinks/jellyfin-tvdb.sandbox";
import { collectKodi } from "./sinks/kodi.sandbox";
import { collectPlex } from "./sinks/plex.sandbox";
import type { ShowLookupHost } from "./sinks/shared";

const collect = (
	adapter: unknown,
	delivery: WebhookDelivery,
	receivedAt: string,
	host: ShowLookupHost & Pick<ScriptHost, "getCurrentIntegration">,
) => {
	switch (adapter) {
		case "integration.kodi":
			return collectKodi(delivery, receivedAt);
		case "integration.emby":
			return collectEmby(delivery, receivedAt, host);
		case "integration.plex-sink":
			return collectPlex(delivery, receivedAt, host);
		case "integration.jellyfin-sink-tmdb":
			return collectJellyfinTmdb(delivery, receivedAt, host);
		case "integration.jellyfin-sink-tvdb":
			return collectJellyfinTvdb(delivery, receivedAt, host);
		default:
			return Effect.succeed(null);
	}
};

/** The entity of each group's title, or null when Ryot is still missing one. */
const storedTitles = Effect.fnUntraced(function* (
	groups: readonly MediaImportBatchEntityGroup[],
	host: Pick<ScriptHost, "executeRyotql">,
) {
	const entityIds: string[] = [];
	for (const { entityRef } of groups) {
		const entityId = yield* storedTitle(entityRef, host);
		if (entityId === null) {
			return null;
		}
		entityIds.push(entityId);
	}
	return entityIds;
});

/**
 * Reads a media server's delivery and answers the play it saves. A play of a title Ryot has no details of yet is left
 * to the integration workflow, which fetches them.
 */
export default defineOperation({
	input: receivedDeliverySchema,
	output: preparedDeliverySchema,
	slug: "integration.prepare-delivery",
	name: "Prepare media server delivery",
	run: ({ plan, runId, receivedAt, ...delivery }, host) =>
		Effect.gen(function* () {
			const adapter = plan.selection["integration-adapter"];
			const collected = yield* collect(adapter, delivery, receivedAt, host);
			if (collected === null || typeof adapter !== "string") {
				return null;
			}
			const read: MediaImportFailure[] = [];
			const groups: MediaImportBatchEntityGroup[] = [];
			for (const record of normalizeMediaRecords(collected, 0, adapter, 0, "retain")) {
				if (record.failure) {
					read.push(record.failure);
				}
				if (record.group) {
					const added = addRecordGroup(groups, record.operationId, record.group, groups.length);
					if (typeof added === "object") {
						read.push(added);
					}
				}
			}
			const entityIds = yield* storedTitles(groups, host);
			if (entityIds === null) {
				return null;
			}
			const { id: integrationId } = yield* host.getCurrentIntegration();
			const populatedEntityId = (index: number) => entityIds[index];
			const lookups = episodeLookups(groups, populatedEntityId);
			const results = yield* resolveEpisodes(
				lookups.map(({ ref }) => ref),
				host.executeRyotql,
			);
			const finalized = yield* Effect.fromResult(
				finalizeMediaGroups({ runId, groups, lookups, results, integrationId, populatedEntityId }),
			).pipe(Effect.mapError((message) => new MediaSandboxError({ message })));
			const admitted = yield* admitIntegrationProgress(
				{
					shortVideos: [],
					recordedCopies: [],
					entityGroups: finalized.groups,
					failures: [...read, ...finalized.failures],
					integration: { integrationId, importRunId: runId },
					populationResults: entityIds.map((entityId, index) => ({
						index,
						entityId,
						status: "completed" as const,
					})),
				},
				host,
			);
			return {
				chunk: createMediaImportChunk(admitted),
				issues: collected.sourceFailure ? [sourceFailureIssue(collected.sourceFailure)] : [],
			};
		}).pipe(Effect.map((prepared) => ({ output: { prepared } }))),
});
