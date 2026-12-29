import { executeRyotqlRecipe } from "@ryot-io/plugin-backend-sdk/core";
import { importRecordReader, writeImportCapture } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Array, Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { readAllPages } from "@ryot-io/plugin-kit/ryotql";

import { mediaImportedCopyKey } from "../../shared/media-copy";
import { mediaCopiesRecipe, mediaCopyBatchSize } from "../../shared/media-copy-recipes";
import { WINDOW_BYTES } from "./collection";
import { MediaNormalizedSourceRecord, MediaSourceRecord } from "./collection-schemas";
import { copySourceKey } from "./copy-keys";
import { addRecordGroup } from "./groups";
import { MediaReadBatchInput, MediaReadBatchOutput } from "./process";
import { withoutRecordedPlays } from "./recorded-plays";
import {
	MediaImportAdapterBatch,
	type MediaImportBatchEntityGroup,
	type MediaImportFailure,
	type MediaImportRecordedCopy,
	type MediaImportShortVideos,
} from "./schemas";
import { addShortVideos, SHORT_VIDEO_LOOKUPS_PER_BATCH, shortVideoLookups } from "./short-videos";

export default defineOperation({
	slug: "import.read-batch",
	input: MediaReadBatchInput,
	output: MediaReadBatchOutput,
	name: "Prepare captured media application batch",
	run: (input, host) =>
		Effect.gen(function* () {
			const read = importRecordReader(MediaNormalizedSourceRecord, WINDOW_BYTES);
			let offset = input.offset;
			let itemIndex = input.itemIndex;
			let dedupKey = input.dedupKey;
			let openDay = input.openDay;
			let done = false;
			const entityGroups: MediaImportBatchEntityGroup[] = [];
			const failures: MediaImportFailure[] = [];
			const shortVideos: MediaImportShortVideos[] = [];
			let bytes = 0;
			let operations = 0;
			for (let count = 0; count < 25;) {
				const next = yield* read("records", offset);
				if (!next) {
					done = true;
					break;
				}
				const record = next.record;
				const size = new TextEncoder().encode(
					yield* Schema.encodeEffect(Schema.fromJsonString(MediaSourceRecord))(record),
				).length;
				const cost = record.group
					? 3 +
						record.group.events.length +
						record.group.collectionMemberships.length +
						(record.group.copies?.length ?? 0)
					: 1;
				if (count && bytes + size > 512 * 1024) {
					break;
				}
				if (operations + cost > 900) {
					break;
				}
				const sameDay = record.shortVideos && addShortVideos(openDay, record.shortVideos);
				if (record.shortVideos && !sameDay) {
					if (openDay) {
						shortVideos.push(openDay);
						openDay = null;
					}
					if (shortVideoLookups(shortVideos).length >= SHORT_VIDEO_LOOKUPS_PER_BATCH) {
						break;
					}
				}
				offset = next.next;
				bytes += size;
				if (sameDay) {
					openDay = sameDay;
					continue;
				}
				count++;
				operations += cost;
				if (record.dedupKey && record.dedupKey === dedupKey) {
					continue;
				}
				dedupKey = record.dedupKey ?? null;
				if (record.failure) {
					failures.push(record.failure);
				}
				if (record.shortVideos) {
					openDay = { ...record.shortVideos, itemIndex: itemIndex++ };
				}
				if (record.group) {
					const added = addRecordGroup(entityGroups, record.operationId, record.group, itemIndex);
					if (added === "new") {
						itemIndex++;
					} else if (added !== "merged") {
						failures.push(added);
					}
				}
			}
			// A day is counted once, so it waits until every record of it was read.
			if (openDay && done && input.lastPage) {
				shortVideos.push(openDay);
				openDay = null;
			}
			const copies = entityGroups.flatMap((group) => group.copies ?? []);
			const sourceKey = copies.length ? yield* copySourceKey(host, input.integration) : undefined;
			const copyKey = (copy: (typeof copies)[number]) =>
				mediaImportedCopyKey(sourceKey, copy.source, copy.sourceId);
			const recorded = new Map(
				(yield* Effect.forEach(
					Array.chunksOf(copies.map(copyKey), mediaCopyBatchSize),
					(copyKeys) =>
						readAllPages((after) =>
							executeRyotqlRecipe(
								host.executeRyotql,
								mediaCopiesRecipe({ kind: "self" }),
								{ copyKeys },
								{ pages: { copies: { after, limit: mediaCopyBatchSize } } },
							),
						),
				)).flatMap(({ items }) => items.map((row) => [row.id, row] as const)),
			);
			const recordedCopies: MediaImportRecordedCopy[] = [];
			const titleGroups = (yield* withoutRecordedPlays(entityGroups, host)).flatMap((group) => {
				if (!group.copies?.length) {
					return [group];
				}
				const unrecorded = group.copies.filter((copy) => {
					const row = recorded.get(copyKey(copy));
					if (row === undefined) {
						return true;
					}
					recordedCopies.push({
						...copy,
						itemIndex: group.itemIndex,
						subjectEntityId: row.entityId,
						sourceLabel: group.entityRef.sourceLabel,
						subjectEntitySchemaSlug: row.entitySchemaSlug,
					});
					return false;
				});
				return unrecorded.length || group.events.length || group.collectionMemberships.length
					? [{ ...group, copies: unrecorded }]
					: [];
			});
			const batch = {
				failures,
				shortVideos,
				recordedCopies,
				entityGroups: titleGroups,
				totalItems:
					titleGroups.length + recordedCopies.length + shortVideos.length + failures.length,
			};
			const result = yield* writeImportCapture([
				{
					name: "batch.json",
					contents: yield* Schema.encodeEffect(Schema.fromJsonString(MediaImportAdapterBatch))(
						batch,
					),
				},
			]);
			return {
				...result,
				done,
				offset,
				openDay,
				dedupKey,
				itemIndex,
				batch: {
					...batch,
					failures: [],
					recordedCopies: recordedCopies.map((copy) =>
						Object.assign(copy, { sourceLabel: copy.sourceLabel.slice(0, 512) }),
					),
					entityGroups: titleGroups.map((group) =>
						Object.assign(group, {
							entityRef: {
								...group.entityRef,
								sourceLabel: group.entityRef.sourceLabel.slice(0, 512),
							},
							collectionMemberships: group.collectionMemberships.map(({ collectionName }) => ({
								collectionName: collectionName.slice(0, 512),
							})),
							events: group.events.map((event) => ({
								...event,
								properties: {},
								...(event.attribution
									? {
											attribution: {
												sourceLabel: null,
												sourceIdentifier: null,
												recordId: event.attribution.recordId,
											},
										}
									: {}),
							})),
						}),
					),
				},
			};
		}).pipe(Effect.map((output) => ({ output }))),
});
