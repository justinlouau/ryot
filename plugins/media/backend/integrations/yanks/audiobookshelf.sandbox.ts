import { executionStartedAt } from "@ryot-io/plugin-backend-sdk/core";
import { httpCallJson } from "@ryot-io/plugin-backend-sdk/http";
import { readImportCapture } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { asRecord } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect, Option, Schema } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../../shared/messages.generated";
import type { ImportEntityRef, MediaIntegrationAdapterResult } from "../../imports/schemas";
import { sourceFetchFailure } from "../../imports/source-helpers";
import { isValidIsbn, normalizeIsbn } from "../../lib/isbn";
import { ownServiceFailure } from "../../lib/service-failure";
import { captureIntegrationWindow } from "../artifacts";
import { integrationRecordId } from "../identity";
import { IntegrationWindowOutput, YankInput } from "../schemas";
import { baseUrl } from "../shared";

const definitionSlug = "integration.audiobookshelf";
const WINDOW_SIZE = 100;

const Metadata = Schema.Struct({
	title: Schema.String,
	asin: Schema.optional(Schema.NullOr(Schema.String)),
	isbn: Schema.optional(Schema.NullOr(Schema.String)),
	itunesId: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Int]))),
});
const Item = Schema.Struct({
	id: Schema.String,
	name: Schema.optional(Schema.String),
	recentEpisode: Schema.optional(
		Schema.NullOr(Schema.Struct({ id: Schema.String, title: Schema.String })),
	),
	media: Schema.optional(
		Schema.NullOr(
			Schema.Struct({
				metadata: Schema.optional(Schema.NullOr(Metadata)),
				ebookFormat: Schema.optional(Schema.NullOr(Schema.String)),
			}),
		),
	),
});
const Progress = Schema.Struct({
	progress: Schema.Finite,
	isFinished: Schema.Boolean,
	ebookProgress: Schema.optional(Schema.NullOr(Schema.Finite)),
});
const ProgressOwner = Schema.Struct({
	libraryItemId: Schema.String,
	episodeId: Schema.optional(Schema.NullOr(Schema.String)),
});
const InProgressResponse = Schema.Struct({ libraryItems: Schema.Array(Item) });
const MeResponse = Schema.Struct({ mediaProgress: Schema.Array(Schema.Unknown) });
const LibrariesResponse = Schema.Struct({
	libraries: Schema.Array(Schema.Struct({ id: Schema.String })),
});
const ListingResponse = Schema.Struct({ results: Schema.Array(Item) });
const Cursor = Schema.Union([
	Schema.Struct({
		offset: Schema.Int,
		occurredAt: Schema.String,
		kind: Schema.Literal("progress"),
		items: Schema.Array(Schema.Struct({ item: Item, progress: Schema.NullOr(Progress) })),
	}),
	Schema.Struct({
		page: Schema.Int,
		itemIndex: Schema.Int,
		libraryIndex: Schema.Int,
		occurredAt: Schema.String,
		kind: Schema.Literal("ownership"),
		libraries: Schema.NullOr(LibrariesResponse),
	}),
]);
const cursorJson = Schema.fromJsonString(Cursor);

const itemRef = (item: typeof Item.Type, ownership: boolean): null | ImportEntityRef => {
	const metadata = item.media?.metadata;
	if (!metadata) {
		return null;
	}
	const isbn = metadata.isbn ? normalizeIsbn(metadata.isbn) : "";
	const ebook = ownership && item.media.ebookFormat === "epub";
	if (!ebook) {
		const asin = metadata.asin?.trim();
		if (asin) {
			return {
				kind: "resolved",
				externalId: asin,
				sourceLabel: metadata.title,
				entitySchemaSlug: "audiobook",
				providerSlug: "audiobook.audible",
			};
		}
		const itunesId = metadata.itunesId == null ? "" : String(metadata.itunesId).trim();
		if (itunesId) {
			return {
				kind: "resolved",
				externalId: itunesId,
				sourceLabel: metadata.title,
				entitySchemaSlug: "podcast",
				providerSlug: "podcast.itunes",
			};
		}
	}
	return (!ownership || ebook) && isValidIsbn(isbn)
		? {
				kind: "unresolved",
				identifierValue: isbn,
				identifierType: "isbn",
				entitySchemaSlug: "book",
				sourceLabel: metadata.title,
			}
		: null;
};

const progressId = (itemId: string, episodeId?: null | string) =>
	episodeId ? `${itemId}/${episodeId}` : itemId;

/** An account's progress by item or episode; entries that cannot be read are left out. */
const readProgress = (entries: typeof MeResponse.Type.mediaProgress) =>
	new Map(
		entries.flatMap((entry) => {
			const owner = Option.getOrNull(Schema.decodeUnknownOption(ProgressOwner)(entry));
			const progress = Option.getOrNull(Schema.decodeUnknownOption(Progress)(entry));
			return owner && progress
				? [[progressId(owner.libraryItemId, owner.episodeId), progress] as const]
				: [];
		}),
	);

export default defineOperation({
	input: YankInput,
	slug: definitionSlug,
	name: "Audiobookshelf yank",
	output: IntegrationWindowOutput,
	run: (input, host, execution) =>
		Effect.gen(function* () {
			if (input.ingestionConfirmation) {
				return { chunkFiles: [], carryFile: null };
			}
			const startedAt = yield* executionStartedAt(execution);
			const integration = yield* host.getCurrentIntegration();
			const settings = asRecord(integration.providerSpecifics);
			const token = typeof settings?.["token"] === "string" ? settings["token"] : "";
			const root = baseUrl(settings?.["baseUrl"]);
			const url = root.endsWith("/api") ? root : `${root}/api`;
			const headers = { Accept: "application/json", Authorization: `Bearer ${token}` };
			const fetch = (path: string) =>
				httpCallJson(host, "Audiobookshelf", "GET", `${url}/${path}`, { headers });
			let cursor: typeof Cursor.Type;
			if (input.ingestionArtifacts) {
				cursor = yield* Schema.decodeEffect(cursorJson)(
					new TextDecoder().decode(yield* readImportCapture("carry")),
				);
			} else {
				const me = yield* fetch("me").pipe(Effect.flatMap(Schema.decodeUnknownEffect(MeResponse)));
				const snapshot = yield* fetch(
					`me/items-in-progress?limit=${Math.max(1, me.mediaProgress.length)}`,
				).pipe(Effect.flatMap(Schema.decodeUnknownEffect(InProgressResponse)));
				const progress = readProgress(me.mediaProgress);
				cursor = {
					offset: 0,
					kind: "progress",
					occurredAt: startedAt,
					items: snapshot.libraryItems.map((item) => ({
						item,
						progress: progress.get(progressId(item.id, item.recentEpisode?.id)) ?? null,
					})),
				};
			}
			const failures: Array<MediaIntegrationAdapterResult["failures"][number]> = [];
			const entityGroups: Array<MediaIntegrationAdapterResult["entityGroups"][number]> = [];
			let next: null | typeof Cursor.Type = null;
			if (cursor.kind === "progress") {
				const end = Math.min(cursor.offset + WINDOW_SIZE, cursor.items.length);
				for (const [index, { item, progress }] of cursor.items
					.slice(cursor.offset, end)
					.entries()) {
					const itemIndex = cursor.offset + index;
					const ref = itemRef(item, false);
					const episode = ref?.entitySchemaSlug === "podcast" ? item.recentEpisode : null;
					if (
						!ref ||
						(ref.entitySchemaSlug === "podcast" && (!episode?.id.trim() || !episode.title.trim()))
					) {
						let detail = catalogMessage("import-failure.no-identifier");
						if (!item.media?.metadata) {
							detail = catalogMessage("import-failure.malformed-item");
						} else if (ref?.entitySchemaSlug === "podcast") {
							detail = catalogMessage("import-failure.no-episode");
						}
						failures.push({
							detail,
							itemIndex,
							sourceIdentifier: item.id,
							stage: "input_transformation",
							sourceLabel: item.media?.metadata?.title ?? item.name,
						});
						continue;
					}
					const sourceIdentifier = progressId(item.id, episode?.id);
					if (progress === null) {
						failures.push(
							sourceFetchFailure({
								itemIndex,
								sourceIdentifier,
								sourceLabel: ref.sourceLabel,
								detail: catalogMessage("import-failure.fetch-failed"),
							}),
						);
						continue;
					}
					const reached = Math.max(progress.progress, progress.ebookProgress ?? 0);
					if (reached <= 0 || (reached === 1 && progress.isFinished)) {
						continue;
					}
					entityGroups.push({
						itemIndex,
						entityRef: ref,
						collectionMemberships: [],
						events: [
							{
								continuousProgress: true,
								eventSchemaSlug: "progress",
								occurredAt: cursor.occurredAt,
								properties: { consumedOn: ["Audiobookshelf"], progressPercent: reached * 100 },
								...(episode
									? {
											unresolvedEpisode: {
												episodeTitle: episode.title,
												type: "podcast-title" as const,
											},
										}
									: {}),
								attribution: {
									sourceIdentifier,
									sourceLabel: ref.sourceLabel,
									recordId: yield* integrationRecordId(["audiobookshelf", sourceIdentifier]),
								},
							},
						],
					});
				}
				if (end < cursor.items.length) {
					next = { ...cursor, offset: end };
				} else if (integration.providerSpecifics["syncCopies"] === true) {
					next = {
						page: 0,
						libraryIndex: 0,
						libraries: null,
						kind: "ownership",
						occurredAt: cursor.occurredAt,
						itemIndex: cursor.items.length,
					};
				}
			} else {
				const libraries =
					cursor.libraries ??
					(yield* fetch("libraries").pipe(
						Effect.flatMap(Schema.decodeUnknownEffect(LibrariesResponse)),
					));
				const library = libraries.libraries[cursor.libraryIndex];
				if (library) {
					let { itemIndex } = cursor;
					const listing = yield* fetch(
						`libraries/${encodeURIComponent(library.id)}/items?expanded=1&limit=${WINDOW_SIZE}&page=${cursor.page}`,
					).pipe(Effect.flatMap(Schema.decodeUnknownEffect(ListingResponse)), Effect.option);
					if (Option.isNone(listing)) {
						failures.push(
							sourceFetchFailure({
								itemIndex: itemIndex++,
								sourceIdentifier: library.id,
								detail: catalogMessage("import-failure.fetch-failed"),
							}),
						);
					}
					const items = Option.isSome(listing) ? listing.value.results : [];
					for (const item of items) {
						const ref = itemRef(item, true);
						if (ref) {
							entityGroups.push({
								itemIndex,
								events: [],
								entityRef: ref,
								collectionMemberships: [],
								copies: [
									{ sourceId: item.id, source: "audiobookshelf", details: { format: "digital" } },
								],
							});
						}
						itemIndex++;
					}
					if (items.length === WINDOW_SIZE) {
						next = { ...cursor, libraries, itemIndex, page: cursor.page + 1 };
					} else if (cursor.libraryIndex + 1 < libraries.libraries.length) {
						next = {
							...cursor,
							page: 0,
							libraries,
							itemIndex,
							libraryIndex: cursor.libraryIndex + 1,
						};
					}
				}
			}
			return yield* captureIntegrationWindow(
				definitionSlug,
				{ failures, entityGroups },
				next ? yield* Schema.encodeEffect(cursorJson)(next) : null,
			);
		}).pipe(
			Effect.mapBoth({
				onSuccess: (output) => ({ output }),
				onFailure: (error) => ownServiceFailure("Audiobookshelf", error),
			}),
		),
});
