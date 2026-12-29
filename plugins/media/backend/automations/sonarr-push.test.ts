import { describe, expect } from "bun:test";

import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { defineSandboxTestHost } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { UTC } from "@ryot-io/plugin-kit/schema";
import { it } from "@ryot-io/testing/effect-test";

import {
	entityRecord,
	eventAutomationContext,
	hostSuccess,
	httpSuccess,
	integrationPushRyotql,
	integrationRecord,
	toRecord,
} from "../../tests/backend/automations/automation-test-utils";
import definition from "./sonarr-push.sandbox";

const { manifest } = definition;

type HttpCall = { url: string; method: string; options: Record<string, unknown> };
type SonarrHost = Pick<
	ScriptHost,
	"log" | "httpCall" | "executeRyotql" | "listIntegrations" | "getUserPreferences"
>;

const showEntity = entityRecord({
	id: "show-1",
	name: "Severance",
	externalId: "371980",
	entitySchemaSlug: "es-show",
	providerId: "script-show-tvdb",
});

const sonarrIntegration = integrationRecord({
	provider: "sonarr",
	providerSpecifics: {
		tagIds: [5, 8],
		profileId: "2",
		apiKey: "sonarr-key",
		rootFolderPath: "/tv",
		baseUrl: "http://sonarr.local/",
		syncCollectionIds: ["collection-1"],
	},
});

const providerSlugs = { "script-show-tmdb": "show.tmdb", "script-show-tvdb": "show.tvdb" };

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
	(calls: HttpCall[]): SonarrHost["httpCall"] =>
	(method, url, options) => {
		calls.push({ url, method, options: toRecord(options) });
		return httpSuccess({});
	};

const createHost = (options: {
	log?: SonarrHost["log"];
	httpCall: SonarrHost["httpCall"];
	entity?: null | ReturnType<typeof entityRecord>;
	integrations?: ReturnType<typeof integrationRecord>[];
}) =>
	defineSandboxTestHost(manifest, {
		httpCall: options.httpCall,
		log: options.log ?? (() => Effect.succeed(null)),
		executeRyotql: integrationPushRyotql(options.entity, providerSlugs),
		getUserPreferences: () => hostSuccess({ timeZone: UTC, disableIntegrations: false }),
		listIntegrations: () =>
			hostSuccess({
				items: options.integrations ?? [],
				pageInfo: { hasMore: false, nextCursor: null },
			}),
	});

describe("sonarr-push sandbox script", () => {
	it.effect("adds a TVDB show with the configured Sonarr tag ids", () =>
		Effect.gen(function* () {
			const calls: HttpCall[] = [];
			const host = createHost({
				entity: showEntity,
				httpCall: createHttpCall(calls),
				integrations: [sonarrIntegration],
			});
			yield* runAutomation(host, { entityId: "show-1", entitySchemaSlug: "show" });
			expect(calls).toHaveLength(1);
			expect(calls[0]?.url).toBe("http://sonarr.local/api/v3/series");
			const body = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
				calls[0]?.options["body"],
			);
			expect(body).toEqual({
				tags: [5, 8],
				tvdbId: 371980,
				monitored: true,
				qualityProfileId: 2,
				rootFolderPath: "/tv",
				addOptions: { searchForMissingEpisodes: true },
			});
		}),
	);
});
