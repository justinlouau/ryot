import type {
	ingestionArtifactsSchema,
	LifecycleCommand,
} from "@ryot-io/plugin-backend-sdk/imports";
import {
	defineOperationReference,
	defineWorkflowReference,
	Effect,
	type WorkflowStep,
} from "@ryot-io/plugin-backend-sdk/workflow";
import { Result, Schema } from "@ryot-io/plugin-kit/effect";

import { ResolveEpisodesInput, ResolveEpisodesOutput } from "../../shared/integration-operations";
import {
	MediaImportPopulationWorkflowInput,
	MediaImportPopulationWorkflowOutput,
	MediaImportResolutionWorkflowInput,
	MediaImportResolutionWorkflowOutput,
} from "../contracts/workflows";
import { episodeLookups, finalizeMediaGroups } from "./finalize";
import { onePlayPerSpan } from "./groups";
import type { MediaImportAdapterBatch } from "./schemas";
import { MediaImportWriteChunkActivityInput } from "./schemas";
import {
	countShortVideos,
	finishedPlays,
	isSourceTitle,
	resolveSourceTitles,
} from "./title-lookups";

export class MediaWorkflowError extends Schema.TaggedError<
	MediaWorkflowError,
	{ readonly brand: unique symbol }
>()("MediaWorkflowError", { message: Schema.String }) {}

const mediaImportResolutionActivitySlugByProvider = {
	"show.tmdb": "media-import-resolve.show.tmdb",
	"movie.tmdb": "media-import-resolve.movie.tmdb",
	"book.hardcover": "media-import-resolve.book.hardcover",
	"book.openlibrary": "media-import-resolve.book.openlibrary",
	"book.google-books": "media-import-resolve.book.google-books",
} as const;

const resolution = defineWorkflowReference({
	workflowSlug: "media-import-resolution",
	input: MediaImportResolutionWorkflowInput,
	output: MediaImportResolutionWorkflowOutput,
});

const population = defineWorkflowReference({
	workflowSlug: "media-import-population",
	input: MediaImportPopulationWorkflowInput,
	output: MediaImportPopulationWorkflowOutput,
});

const episodes = defineOperationReference({
	input: ResolveEpisodesInput,
	output: ResolveEpisodesOutput,
	operationSlug: "import.resolve-episodes",
});

const chunkWriter = defineOperationReference({
	operationSlug: "import.write-chunks",
	input: MediaImportWriteChunkActivityInput,
	output: Schema.Struct({ chunkHandles: Schema.Array(Schema.String) }),
});

const resolutionCandidates = (entitySchemaSlug: string) =>
	Object.entries(mediaImportResolutionActivitySlugByProvider).flatMap(
		([providerSlug, operationSlug]) =>
			providerSlug.startsWith(`${entitySchemaSlug}.`) ? [{ providerSlug, operationSlug }] : [],
	);

type BatchStep =
	ReturnType<WorkflowStep["child"]> | ReturnType<typeof Effect.fail<MediaWorkflowError>>;

export function* runMediaImportBatch(
	step: WorkflowStep,
	input: {
		runId: string;
		batchIndex: number;
		integrationId?: string;
		command: LifecycleCommand;
		batch: typeof MediaImportAdapterBatch.Type;
		ingestionArtifacts?: typeof ingestionArtifactsSchema.Type;
	},
): Generator<BatchStep, { readonly chunkHandles: readonly string[] }, unknown> {
	const { batch, batchIndex, integrationId } = input;
	const plays = yield* finishedPlays(step, batchIndex, batch.entityGroups);
	const titles = yield* resolveSourceTitles(step, batchIndex, onePlayPerSpan(plays.groups));
	const resolutionItems = titles.groups.flatMap((group, index) =>
		group.entityRef.kind === "unresolved" && !isSourceTitle(group.entityRef.identifierType)
			? [
					{
						index,
						value: group.entityRef.identifierValue,
						identifierType: group.entityRef.identifierType,
						candidates: resolutionCandidates(group.entityRef.entitySchemaSlug),
					},
				]
			: [],
	);
	const resolutionOutput =
		resolutionItems.length > 0
			? yield* step.child(`resolve-${batchIndex}`, resolution, { items: resolutionItems })
			: { results: [] };
	const resolutionByIndex = new Map(
		resolutionOutput.results.map((result) => [result.index, result]),
	);
	const resolvedGroups = titles.groups.map((group, index) => {
		if (group.entityRef.kind === "resolved") {
			return group;
		}
		const result = resolutionByIndex.get(index);
		return result?.status === "resolved"
			? {
					...group,
					entityRef: {
						kind: "resolved" as const,
						externalId: result.externalId,
						providerSlug: result.providerSlug,
						sourceLabel: group.entityRef.sourceLabel,
						entitySchemaSlug: group.entityRef.entitySchemaSlug,
					},
				}
			: group;
	});
	const populationItems = resolvedGroups.flatMap((group, index) =>
		group.entityRef.kind === "resolved"
			? [
					{
						index,
						externalId: group.entityRef.externalId,
						providerSlug: group.entityRef.providerSlug,
						entitySchemaSlug: group.entityRef.entitySchemaSlug,
						command: {
							...input.command,
							itemIdentity: JSON.stringify([
								input.command.itemIdentity,
								"population",
								group.itemIndex,
							]),
						},
					},
				]
			: [],
	);
	const populationOutput =
		populationItems.length > 0
			? yield* step.child(`populate-${batchIndex}`, population, { items: populationItems })
			: { results: [] };
	const populationByIndex = new Map(
		populationOutput.results.map((result) => [result.index, result]),
	);
	const populatedEntityId = (index: number) => {
		const populated = populationByIndex.get(index);
		return populated?.status === "completed" ? populated.entityId : undefined;
	};
	const lookups = episodeLookups(resolvedGroups, populatedEntityId);
	const episodeOutput =
		lookups.length > 0
			? yield* step.activity(`episodes-${batchIndex}`, episodes, {
					refs: lookups.map(({ ref }) => ref),
				})
			: { results: [] };
	const finalized = finalizeMediaGroups({
		lookups,
		integrationId,
		populatedEntityId,
		runId: input.runId,
		groups: resolvedGroups,
		results: episodeOutput.results,
	});
	if (Result.isFailure(finalized)) {
		return yield* Effect.fail(new MediaWorkflowError({ message: finalized.failure }));
	}
	const shortVideos = yield* countShortVideos(step, batchIndex, batch.shortVideos);
	const chunk = yield* step.activity(`chunks-${batchIndex}`, chunkWriter, {
		...(input.ingestionArtifacts ? { ingestionArtifacts: input.ingestionArtifacts } : {}),
		...(integrationId === undefined
			? {}
			: { integration: { integrationId, importRunId: input.runId } }),
		shortVideos,
		recordedCopies: batch.recordedCopies,
		entityGroups: finalized.success.groups,
		populationResults: populationOutput.results,
		failures: [
			...batch.failures,
			...plays.failures,
			...titles.failures,
			...finalized.success.failures,
		],
	});
	return chunk;
}
