import { describe, expect } from "bun:test";

import type { LogEntry, ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { UTC } from "@ryot-io/plugin-kit/schema";
import { it } from "@ryot-io/testing/effect-test";

import {
	entityRecord,
	eventAutomationContext,
	hostSuccess,
	httpFailure,
	httpSuccess,
	integrationPushRyotql,
	integrationRecord,
	toRecord,
} from "../../tests/backend/automations/automation-test-utils";
import definition from "./radarr-push.sandbox";

const { manifest } = definition;

type HttpCall = { url: string; method: string; options: Record<string, unknown> };
type RadarrHost = Pick<
	ScriptHost,
	"log" | "httpCall" | "executeRyotql" | "listIntegrations" | "getUserPreferences"
>;

const movieEntity = entityRecord({
	id: "movie-1",
	externalId: "603",
	name: "The Matrix",
	entitySchemaSlug: "es-movie",
	providerId: "script-movie-tmdb",
});

const radarrIntegration = integrationRecord({
	provider: "radarr",
	providerSpecifics: {
		profileId: "4",
		tagIds: [3, 7],
		apiKey: "radarr-key",
		rootFolderPath: "/movies",
		baseUrl: "http://radarr.local",
		syncCollectionIds: ["collection-1"],
	},
});

const providerSlugs = { "script-movie-tvdb": "movie.tvdb", "script-movie-tmdb": "movie.tmdb" };

const createAutomation = (properties: Record<string, string>) =>
	eventAutomationContext({
		entityId: "collection-1",
		eventSchemaPluginId: null,
		entitySchemaPluginId: null,
		entitySchemaSlug: "collection",
		eventSchemaSlug: "add-entity-to-collection",
		properties: { relationshipId: "rel-1", relationshipProperties: {}, ...properties },
	});

const runAutomation = (
	host: Parameters<typeof definition.run>[1],
	...input: Parameters<typeof createAutomation>
) => Effect.flatMap(createAutomation(...input), (automation) => definition.run(automation, host));

const createHttpCall =
	(calls: HttpCall[]): RadarrHost["httpCall"] =>
	(method, url, options) => {
		calls.push({ url, method, options: toRecord(options) });
		return httpSuccess({});
	};

const createLog =
	(batches: (readonly LogEntry[])[]): RadarrHost["log"] =>
	(entries) =>
		Effect.sync(() => {
			batches.push(entries);
			return null;
		});

const createHost = (options: {
	log?: RadarrHost["log"];
	disableIntegrations?: boolean;
	httpCall: RadarrHost["httpCall"];
	entity?: null | ReturnType<typeof entityRecord>;
	integrations?: ReturnType<typeof integrationRecord>[];
}) =>
	defineSandboxTestHost(manifest, {
		httpCall: options.httpCall,
		log: options.log ?? (() => Effect.succeed(null)),
		executeRyotql: integrationPushRyotql(options.entity, providerSlugs),
		getUserPreferences: () =>
			hostSuccess({ timeZone: UTC, disableIntegrations: options.disableIntegrations ?? false }),
		listIntegrations: () =>
			hostSuccess({
				items: options.integrations ?? [],
				pageInfo: { hasMore: false, nextCursor: null },
			}),
	});

describe("radarr-push sandbox script", () => {
	it.effect("adds a TMDB movie to each matching Radarr integration", () =>
		Effect.gen(function* () {
			const calls: HttpCall[] = [];
			const host = createHost({
				entity: movieEntity,
				httpCall: createHttpCall(calls),
				integrations: [radarrIntegration],
			});
			yield* runAutomation(host, { entityId: "movie-1", entitySchemaSlug: "movie" });
			expect(calls).toHaveLength(1);
			expect(calls[0]?.method).toBe("POST");
			expect(calls[0]?.url).toBe("http://radarr.local/api/v3/movie");
			expect(calls[0]?.options["headers"]).toEqual({
				"X-Api-Key": "radarr-key",
				"Content-Type": "application/json",
			});
			const body = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
				calls[0]?.options["body"],
			);
			expect(body).toEqual({
				tmdbId: 603,
				tags: [3, 7],
				monitored: true,
				qualityProfileId: 4,
				rootFolderPath: "/movies",
				addOptions: { searchForMovie: true },
			});
		}),
	);

	it.effect("no-ops for non-movies, non-TMDB entities, and unmatched collections", () =>
		Effect.gen(function* () {
			const calls: HttpCall[] = [];
			const httpCall = createHttpCall(calls);
			const base = { httpCall, integrations: [radarrIntegration] };
			const unmatched = integrationRecord({
				provider: "radarr",
				providerSpecifics: {
					tagIds: [3, 7],
					profileId: "4",
					apiKey: "radarr-key",
					rootFolderPath: "/movies",
					syncCollectionIds: ["other"],
					baseUrl: "http://radarr.local",
				},
			});
			yield* Effect.all(
				[
					runAutomation(createHost({ ...base, entity: movieEntity }), {
						entityId: "show-1",
						entitySchemaSlug: "show",
					}),
					runAutomation(
						createHost({
							...base,
							entity: entityRecord({ ...movieEntity, providerId: "script-movie-tvdb" }),
						}),
						{ entityId: "movie-1", entitySchemaSlug: "movie" },
					),
					runAutomation(createHost({ httpCall, entity: movieEntity, integrations: [unmatched] }), {
						entityId: "movie-1",
						entitySchemaSlug: "movie",
					}),
				],
				{ concurrency: "unbounded" },
			);
			expect(calls).toHaveLength(0);
		}),
	);

	it.effect("honors the user's disabled-integration preference", () =>
		Effect.gen(function* () {
			const calls: HttpCall[] = [];
			const host = createHost({
				entity: movieEntity,
				disableIntegrations: true,
				httpCall: createHttpCall(calls),
				integrations: [radarrIntegration],
			});
			yield* runAutomation(host, { entityId: "movie-1", entitySchemaSlug: "movie" });
			expect(calls).toHaveLength(0);
		}),
	);

	it.effect("treats an expected Radarr HTTP failure as non-fatal", () =>
		Effect.gen(function* () {
			const warnings: (readonly LogEntry[])[] = [];
			const host = createHost({
				entity: movieEntity,
				log: createLog(warnings),
				integrations: [radarrIntegration],
				httpCall: () => httpFailure("already exists"),
			});
			const result = yield* runAutomation(host, { entityId: "movie-1", entitySchemaSlug: "movie" });
			expect(result).toEqual({});
			expect(warnings).toEqual([
				[
					{
						level: "warning",
						message: "Radarr push failed",
						attributes: { error: "already exists" },
					},
				],
			]);
		}),
	);
});
