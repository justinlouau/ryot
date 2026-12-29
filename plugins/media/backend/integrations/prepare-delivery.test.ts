import { expect } from "bun:test";

import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { inMemoryRyotql } from "@ryot-io/ryotql-recipes/test-utils";
import { it } from "@ryot-io/testing/effect-test";

import { catalogMessage } from "../../shared/messages.generated";
import {
	execution,
	hostSuccess,
	integrationRecord,
} from "../../tests/backend/automations/automation-test-utils";
import definition from "./prepare-delivery.sandbox";
import { mediaSourceIntegrationProviders } from "./providers";

const mediaOwner = "media-owner";
const receivedAt = "2026-01-01T20:00:00.000Z";
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const title = (
	id: string,
	entitySchemaSlug: string,
	externalId: null | string,
	{
		database = "tmdb",
		populatedAt = receivedAt,
	}: { database?: string; populatedAt?: null | string } = {},
) => ({
	id,
	externalId,
	populatedAt,
	properties: {},
	entitySchemaSlug,
	entitySchemaPluginId: mediaOwner,
	providerId: `${entitySchemaSlug}.${database}`,
});

const link = (sourceEntityId: string, targetEntityId: string, relationshipSchemaSlug: string) => ({
	sourceEntityId,
	targetEntityId,
	relationshipSchemaSlug,
	relationshipSchemaPluginId: mediaOwner,
	id: `${sourceEntityId}-${targetEntityId}`,
});

const numbered = (id: string, slug: string, numbers: Record<string, number>) => ({
	...title(id, slug, null),
	properties: numbers,
});

const executeRyotql = inMemoryRyotql({
	pluginId: mediaOwner,
	tables: {
		event: [],
		sandboxProvider: ["movie.tmdb", "movie.tvdb", "show.tmdb"].map((slug) => ({ slug, id: slug })),
		relationship: [
			link("show", "season", "show-to-show-season"),
			link("season", "episode", "show-season-to-show-episode"),
		],
		entity: [
			title("movie", "movie", "7"),
			title("movie-tvdb", "movie", "7", { database: "tvdb" }),
			title("unfetched", "movie", "8", { populatedAt: null }),
			title("show", "show", "9"),
			numbered("season", "show-season", { seasonNumber: 1 }),
			numbered("episode", "show-episode", { episodeNumber: 2 }),
		],
	},
});

const prepare = (adapter: string, payload: unknown, providerSpecifics = {}) =>
	Effect.gen(function* () {
		const { output } = yield* runSandboxTestScript(
			definition,
			{
				receivedAt,
				runId: "run",
				contentType: "application/json",
				rawBody: typeof payload === "string" ? payload : yield* encodeJson(payload),
				plan: { operation: "integration", selection: { "integration-adapter": adapter } },
			},
			defineSandboxTestHost(definition.manifest, {
				executeRyotql,
				log: () => hostSuccess(null),
				getPluginConfig: () => hostSuccess({}),
				getCurrentIntegration: () =>
					hostSuccess(integrationRecord({ lot: "sink", providerSpecifics })),
			}),
			execution,
		);
		return output.prepared;
	});

const jellyfin = (fields: Record<string, unknown> = {}) => ({
	Name: "A film",
	ItemType: "Movie",
	RunTimeTicks: 100,
	Provider_tmdb: "7",
	Provider_tvdb: "7",
	PlaybackPositionTicks: 40,
	NotificationType: "PlaybackProgress",
	...fields,
});

const kodi = (fields: Record<string, unknown> = {}) => ({
	progress: 40,
	lot: "movie",
	identifier: "7",
	...fields,
});

const payloads: Record<string, unknown> = {
	"integration.kodi": kodi(),
	"integration.jellyfin-sink-tmdb": jellyfin(),
	"integration.jellyfin-sink-tvdb": jellyfin(),
	"integration.emby": {
		PlaybackInfo: { PositionTicks: 40 },
		Item: { Type: "Movie", Name: "A film", RunTimeTicks: 100, ProviderIds: { Tmdb: "7" } },
	},
	"integration.plex-sink": {
		event: "media.pause",
		Metadata: {
			duration: 100,
			type: "movie",
			viewOffset: 40,
			title: "A film",
			Guid: [{ id: "tmdb://7" }],
		},
	},
};

const adapters = mediaSourceIntegrationProviders.flatMap((provider) => {
	if (!("prepare" in provider)) {
		return [];
	}
	const adapter = provider.plan.selections["integration-adapter"];
	return "value" in adapter ? [adapter.value] : Object.values(adapter.cases);
});

it.effect.each(adapters)("%s saves a play of a stored title, when it arrived", (adapter) =>
	Effect.gen(function* () {
		const prepared = yield* prepare(adapter, payloads[adapter]);
		expect(prepared?.issues).toEqual([]);
		expect(prepared?.chunk).toMatchObject({
			failures: [],
			items: [
				{
					relationships: [{ relationshipSchemaSlug: "in-media-library" }],
					entities: [
						{ entityId: adapter.endsWith("tvdb") ? "movie-tvdb" : "movie" },
						{ alias: "media-library" },
					],
					events: [
						{
							occurredAt: receivedAt,
							eventSchemaSlug: "progress",
							coalescing: { kind: "sample" },
							properties: { progressPercent: 40, integrationSourceKey: "integration-1-source" },
						},
					],
				},
			],
		});
	}),
);

const kodiEpisode = (number: number) =>
	prepare(
		"integration.kodi",
		kodi({ lot: "show", identifier: "9", show_season_number: 1, show_episode_number: number }),
	);

it.effect("saves a play on its episode, and reports an episode the title lacks", () =>
	Effect.gen(function* () {
		const found = yield* kodiEpisode(2);
		expect(found?.chunk.failures).toEqual([]);
		expect(found?.chunk.items[0]?.events).toMatchObject([{ subjectEntityId: "episode" }]);
		const missing = yield* kodiEpisode(3);
		expect(missing?.issues).toEqual([]);
		expect(missing?.chunk.items[0]?.events).toEqual([]);
		expect(missing?.chunk.failures).toMatchObject([
			{
				stage: "provider_resolution",
				detail: catalogMessage("import-failure.unresolved-episode", { season: 1, episode: 3 }),
			},
		]);
	}),
);

it.effect("leaves titles without details, and other sources, to the workflow", () =>
	Effect.gen(function* () {
		expect(yield* prepare("integration.kodi", kodi({ identifier: "8" }))).toBeNull();
		expect(yield* prepare("integration.kodi", kodi({ identifier: "404" }))).toBeNull();
		expect(yield* prepare("integration.spotify", kodi())).toBeNull();
	}),
);

it.effect("saves nothing from an ignored event, and fails a delivery it can't read or save", () =>
	Effect.gen(function* () {
		const ignored = yield* prepare(
			"integration.jellyfin-sink-tmdb",
			jellyfin({ NotificationUsername: "ben" }),
			{ username: "ana" },
		);
		expect(ignored).toEqual({ issues: [], chunk: { items: [], failures: [] } });
		const unreadable = yield* prepare("integration.plex-sink", "not json");
		expect(unreadable).toMatchObject({
			chunk: { items: [], failures: [{ stage: "input_transformation" }] },
			issues: [
				{ severity: "error", attribution: null, reason: { code: "input-transformation-failed" } },
			],
		});
		const unsaveable = yield* prepare("integration.kodi", kodi({ identifier: "7".repeat(1025) }));
		expect(unsaveable?.chunk).toMatchObject({
			items: [],
			failures: [{ detail: catalogMessage("import-failure.too-large") }],
		});
	}),
);
