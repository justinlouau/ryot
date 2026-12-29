import { expect } from "bun:test";

import { DatabaseSession } from "@ryot-io/kernel-backend/platform/db/session";
import { withLayer } from "@ryot-io/testing/effect-test";
import { sql } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { createLegacyDescriptionInputsSql } from "./description-normalization";
import { GamePlaythroughCutoverLive } from "./game-playthrough-cutover";
import { insertUsers, legacyDatabaseLayer, mediaPluginId } from "./legacy-database.test-support";
import { buildMetadataMigrationSql, buildPopulatedMetadataIdsSql } from "./metadata-mapping";
import { buildReferencedGlobalEntityIdsSql, withReservedConnection } from "./shared";

withLayer(() => legacyDatabaseLayer("game_playthrough_cutover")).effect(
	"splits hardware out of video game sources once",
	() =>
		Effect.gen(function* () {
			const session = yield* DatabaseSession;
			yield* withReservedConnection((connection) => insertUsers(connection, ["user-a", "user-b"]));
			yield* session.run((db) =>
				db.execute(sql`
				INSERT INTO sandbox_provider (id, slug, root_entity_schema_slug, name, information, plugin_id)
				VALUES ('games', 'video-game.igdb', 'video-game', '{}', '{}', ${mediaPluginId})
			`),
			);
			yield* session.run((db) =>
				db.execute(sql`
				INSERT INTO entity (id, name, provider_id, entity_schema_slug, entity_schema_plugin_id, properties)
				VALUES ('movie', 'Movie', NULL, 'movie', ${mediaPluginId}, '{}')
			`),
			);
			yield* withReservedConnection((connection) =>
				Effect.forEach(
					[
						`INSERT INTO metadata (id, title, lot, source, identifier, video_game_specifics)
						VALUES ('game', 'Game', 'video_game', 'igdb', '1',
							'{"time_to_beat":{"hastily":36000,"normally":54000,"completely":72000},"platform_releases":[{"name":"PC (Microsoft Windows)","release_region":"Worldwide"}]}')`,
						`INSERT INTO user_to_entity (id, user_id, metadata_id) VALUES ('membership', 'user-a', 'game')`,
						createLegacyDescriptionInputsSql,
						buildReferencedGlobalEntityIdsSql(),
						buildPopulatedMetadataIdsSql(),
						buildMetadataMigrationSql([
							{
								source: "igdb",
								lot: "video_game",
								providerId: "games",
								entitySchemaSlug: "video-game",
								entitySchemaPluginId: mediaPluginId,
							},
						]),
					],
					(statement) => connection.executeRaw(statement, []),
					{ discard: true },
				),
			);
			yield* session.run((db) =>
				db.execute(sql`
				INSERT INTO plugin_installation (id, user_id, plugin_id, user_settings)
				VALUES ('hardware-only', 'user-a', ${mediaPluginId}, '{"consumedOnVideoGame":["PC","Switch"],"allowNsfw":true}'),
					('mixed', 'user-b', ${mediaPluginId}, '{"consumedOnVideoGame":["Steam","Steam Deck"]}')
			`),
			);
			const record = (id: string, entityId: string, consumedOn: string, completionKey?: string) =>
				session.run((db) =>
					db.execute(sql`
					INSERT INTO event (id, user_id, entity_id, event_schema_slug, event_schema_plugin_id, occurred_at, properties)
					VALUES (${id}, 'user-a', ${entityId}, ${completionKey === undefined ? "progress" : "complete"}, ${mediaPluginId}, now(),
						jsonb_strip_nulls(jsonb_build_object('consumedOn', ${consumedOn}::jsonb, 'completionKey', ${completionKey ?? null}::text)))
				`),
				);
			yield* record("automatic", "game", '["PS5", "Physical"]', "progress:source");
			yield* record("hardware", "game", '["PC (Microsoft Windows)"]');
			yield* record("movie", "movie", '["PC"]');
			yield* record("several", "game", '["PC", "Steam Deck"]');
			yield* record("source", "game", '["PS5", "Physical"]');
			yield* record("store", "game", '["Steam"]');

			const migrate = Effect.scoped(Layer.build(GamePlaythroughCutoverLive));
			yield* migrate;
			yield* record("typed-later", "game", '["PC"]');
			yield* migrate;

			expect(
				yield* session.run((db) =>
					db.execute(sql`SELECT id, revision, properties FROM event ORDER BY id`, "objects"),
				),
			).toEqual([
				{
					revision: 0,
					id: "automatic",
					properties: {
						consumedOn: ["Physical"],
						platform: "PlayStation 5",
						completionKey: "progress:source",
					},
				},
				{ revision: 0, id: "hardware", properties: { platform: "PC" } },
				{ id: "movie", revision: 0, properties: { consumedOn: ["PC"] } },
				{ revision: 0, id: "several", properties: { consumedOn: ["PC", "Steam Deck"] } },
				{
					revision: 0,
					id: "source",
					properties: { consumedOn: ["Physical"], platform: "PlayStation 5" },
				},
				{ id: "store", revision: 0, properties: { consumedOn: ["Steam"] } },
				{ revision: 0, id: "typed-later", properties: { consumedOn: ["PC"] } },
			]);
			expect(
				yield* session.run((db) =>
					db.execute(
						sql`SELECT id, user_settings AS settings FROM plugin_installation ORDER BY id`,
						"objects",
					),
				),
			).toEqual([
				{
					id: "hardware-only",
					settings: { allowNsfw: true, platformsVideoGame: ["PC", "Nintendo Switch"] },
				},
				{
					id: "mixed",
					settings: { consumedOnVideoGame: ["Steam"], platformsVideoGame: ["Steam Deck"] },
				},
			]);
			expect(
				yield* session.run((db) =>
					db.execute(
						sql`SELECT properties -> 'timeToBeat' AS "timeToBeat", properties -> 'platformReleases' AS "platformReleases" FROM entity WHERE id = 'game'`,
						"objects",
					),
				),
			).toEqual([
				{
					platformReleases: [{ name: "PC", releaseRegion: "Worldwide" }],
					timeToBeat: { mainStory: 600, mainAndExtras: 900, completionist: 1200 },
				},
			]);
		}),
);
