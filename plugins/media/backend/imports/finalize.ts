import { Result } from "@ryot-io/plugin-kit/effect";

import { consumptionEventSlugs } from "../../shared/consumption-projection";
import type {
	ResolveEpisodesOutput,
	ResolveEpisodesRef,
} from "../../shared/integration-operations";
import type { UnresolvedEpisodeRef } from "../../shared/media-history";
import { catalogMessage } from "../../shared/messages.generated";
import { importEntityRefIdentifier } from "./groups";
import type {
	MediaImportBatchEntityGroup,
	MediaImportFailure,
	MediaImportWriteChunkInput,
} from "./schemas";
import { mediaEventUnit } from "./units";

type FinalizedEvent = FinalizedEntityGroup["events"][number];
type FinalizedEntityGroup = MediaImportWriteChunkInput["entityGroups"][number];

const episodeSchemaSlug = {
	show: "show-episode",
	podcast: "podcast-episode",
	"show-season": "show-season",
	"podcast-title": "podcast-episode",
} satisfies Record<UnresolvedEpisodeRef["type"], string>;

const unresolvedEpisodeDetail = (episode: UnresolvedEpisodeRef) => {
	if (episode.type === "show-season") {
		return catalogMessage("import-failure.unresolved-season", { season: episode.seasonNumber });
	}
	if (episode.type === "show") {
		return catalogMessage("import-failure.unresolved-episode", {
			season: episode.seasonNumber,
			episode: episode.episodeNumber,
		});
	}
	return catalogMessage("import-failure.unresolved-podcast-episode", {
		episode:
			episode.type === "podcast-title" ? episode.episodeTitle : String(episode.episodeNumber),
	});
};

type Groups = readonly MediaImportBatchEntityGroup[];
type PopulatedEntityId = (groupIndex: number) => string | undefined;

const episodeRef = (
	index: number,
	parentEntityId: string,
	episode: UnresolvedEpisodeRef,
): ResolveEpisodesRef => {
	if (episode.type === "show" || episode.type === "show-season") {
		const season = { index, showEntityId: parentEntityId, seasonNumber: episode.seasonNumber };
		return episode.type === "show"
			? { ...season, kind: "show", episodeNumber: episode.episodeNumber }
			: { ...season, kind: "show-season" };
	}
	const podcast = { index, podcastEntityId: parentEntityId };
	return episode.type === "podcast-title"
		? { ...podcast, kind: "podcast-title", episodeTitle: episode.episodeTitle }
		: { ...podcast, kind: "podcast", episodeNumber: episode.episodeNumber };
};

/** The episodes to find for the events and copies of titles Ryot has. */
export const episodeLookups = (groups: Groups, populatedEntityId: PopulatedEntityId) =>
	groups
		.flatMap((group, groupIndex) => {
			const parentEntityId = populatedEntityId(groupIndex);
			return parentEntityId === undefined
				? []
				: [...group.events, ...(group.copies ?? [])].flatMap(
						({ operationId, unresolvedEpisode }) =>
							unresolvedEpisode ? [{ operationId, parentEntityId, unresolvedEpisode }] : [],
					);
		})
		.map(({ operationId, parentEntityId, unresolvedEpisode }, index) => ({
			operationId,
			ref: episodeRef(index, parentEntityId, unresolvedEpisode),
		}));

/** Points events and copies at the episodes found for them, and reports the ones not found. Fails when the answers don't match the lookups. */
export const finalizeMediaGroups = (input: {
	readonly runId: string;
	readonly groups: Groups;
	readonly integrationId: string | undefined;
	readonly populatedEntityId: PopulatedEntityId;
	readonly lookups: ReturnType<typeof episodeLookups>;
	readonly results: (typeof ResolveEpisodesOutput.Type)["results"];
}): Result.Result<
	{ readonly groups: FinalizedEntityGroup[]; readonly failures: MediaImportFailure[] },
	string
> => {
	const { lookups } = input;
	const answeredRequests = new Set<number>();
	const episodeEntityIdByOperation = new Map<string, null | string>();
	for (const result of input.results) {
		const request = lookups[result.index];
		if (!request) {
			return Result.fail(`Episode resolution returned an unexpected index ${result.index}`);
		}
		if (answeredRequests.has(result.index)) {
			return Result.fail(`Episode resolution returned a duplicate index ${result.index}`);
		}
		answeredRequests.add(result.index);
		episodeEntityIdByOperation.set(request.operationId, result.entityId);
	}
	const unansweredRequests = lookups.flatMap((_, index) =>
		answeredRequests.has(index) ? [] : [index],
	);
	if (unansweredRequests.length > 0) {
		return Result.fail(`Episode resolution omitted indices ${unansweredRequests.join(", ")}`);
	}
	const failures: MediaImportFailure[] = [];
	const groups: FinalizedEntityGroup[] = [];
	for (const [groupIndex, group] of input.groups.entries()) {
		const events: FinalizedEvent[] = [];
		for (const event of group.events) {
			const importedSourceRun = event.properties["sourceRun"];
			const manualConsumption =
				input.integrationId === undefined &&
				consumptionEventSlugs.some((slug) => slug === event.eventSchemaSlug);
			if (
				manualConsumption &&
				importedSourceRun !== undefined &&
				typeof importedSourceRun !== "string"
			) {
				return Result.fail("Import source run identity must be a string");
			}
			const sourceRun =
				typeof importedSourceRun === "string" && importedSourceRun.startsWith("occurrence:trakt:")
					? importedSourceRun
					: `${input.runId}:${typeof importedSourceRun === "string" ? importedSourceRun : event.operationId}`;
			if (manualConsumption && sourceRun.length > 200) {
				return Result.fail("Import source run identity exceeds its declared size");
			}
			const finalized = {
				occurredAt: event.occurredAt,
				attribution: event.attribution,
				operationId: event.operationId,
				sourceItemIndex: event.sourceItemIndex,
				eventSchemaSlug: event.eventSchemaSlug,
				...(event.continuousProgress === undefined
					? {}
					: { continuousProgress: event.continuousProgress }),
				...(event.progressSince === undefined ? {} : { progressSince: event.progressSince }),
				properties: manualConsumption ? { ...event.properties, sourceRun } : event.properties,
			};
			if (!event.unresolvedEpisode) {
				events.push(finalized);
				continue;
			}
			if (!episodeEntityIdByOperation.has(event.operationId)) {
				continue;
			}
			const subjectEntityId = episodeEntityIdByOperation.get(event.operationId);
			if (!subjectEntityId) {
				failures.push({
					stage: "provider_resolution",
					operationId: event.operationId,
					recordKind: event.eventSchemaSlug,
					unit: mediaEventUnit(event.eventSchemaSlug),
					entitySchemaSlug: group.entityRef.entitySchemaSlug,
					itemIndex: event.sourceItemIndex ?? group.itemIndex,
					detail: unresolvedEpisodeDetail(event.unresolvedEpisode),
					sourceLabel: event.attribution?.sourceLabel ?? group.entityRef.sourceLabel,
					sourceIdentifier:
						event.attribution?.sourceIdentifier ?? importEntityRefIdentifier(group.entityRef),
				});
				continue;
			}
			events.push({
				...finalized,
				subjectEntityId,
				subjectEntitySchemaSlug: episodeSchemaSlug[event.unresolvedEpisode.type],
			});
		}
		const copies = (group.copies ?? []).flatMap((copy) => {
			if (copy.unresolvedEpisode === undefined) {
				return [copy];
			}
			const subjectEntityId = episodeEntityIdByOperation.get(copy.operationId);
			if (subjectEntityId) {
				return [
					{
						...copy,
						subjectEntityId,
						subjectEntitySchemaSlug: episodeSchemaSlug[copy.unresolvedEpisode.type],
					},
				];
			}
			if (input.populatedEntityId(groupIndex) !== undefined) {
				failures.push({
					recordKind: "media-copy",
					itemIndex: group.itemIndex,
					stage: "provider_resolution",
					operationId: copy.operationId,
					sourceIdentifier: copy.sourceId,
					unit: catalogMessage("ownership.copies"),
					sourceLabel: group.entityRef.sourceLabel,
					detail: unresolvedEpisodeDetail(copy.unresolvedEpisode),
				});
			}
			return [];
		});
		groups.push({ ...group, events, ...(group.copies === undefined ? {} : { copies }) });
	}
	return Result.succeed({ groups, failures });
};
