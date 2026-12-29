import { expect } from "bun:test";

import { DatabaseSession } from "@ryot-io/kernel-backend/platform/db/session";
import * as tables from "@ryot-io/kernel-backend/schema/tables/combined";
import { withLayer } from "@ryot-io/testing/effect-test";
import { Effect } from "effect";

import {
	executeRecipe,
	insertEntities,
	insertEpisodicTitle,
	linkToLibrary,
	mediaDatabaseLayer,
	mediaPluginId,
	mediaReference,
	utcDay,
} from "../../tests/media-database";
import { mediaMonitoringSweepRecipe } from "./media-monitoring-ryotql";

const startedAt = utcDay(0);
const hoursBefore = (hours: number) => new Date(startedAt.getTime() - hours * 3_600_000);

const insertShow = (id: string, productionStatus: null | string, episodeDays: number) =>
	insertEpisodicTitle(
		id,
		"show",
		[{ id: `${id}-e1`, days: episodeDays }],
		productionStatus === null ? {} : { productionStatus },
	);

withLayer(mediaDatabaseLayer("media_monitoring_sweep")).effect(
	"pages due titles by their last check: finished shows weekly unless an episode is recent, the rest daily",
	() =>
		Effect.gen(function* () {
			const session = yield* DatabaseSession;
			yield* session.run((db) =>
				db
					.insert(tables.sandboxProvider)
					.values({
						id: "provider",
						slug: "provider",
						pluginId: mediaPluginId,
						rootEntitySchemaSlug: "show",
						information: { source: "fixture" },
						name: { namespace: "media", key: "test.provider" },
					}),
			);
			yield* insertShow("ended-old", "Ended", -400);
			yield* insertShow("ended-week-ago", "Ended", -400);
			yield* insertShow("cancelled-old", "CANCELLED", -400);
			yield* insertShow("ended-recent", "Ended", -3);
			yield* insertShow("ended-upcoming", "Canceled", 20);
			yield* insertShow("running-old", "Returning Series", -400);
			yield* insertShow("unknown-old", null, -400);
			yield* insertEntities([
				{ slug: "movie", id: "movie-today" },
				{ slug: "movie", id: "movie-unmonitored" },
				{ slug: "movie", id: "movie-never-checked" },
				{ slug: "movie", id: "movie-released", properties: { productionStatus: "Ended" } },
			]);
			const checkedHoursAgo = {
				"ended-old": 155,
				"movie-today": 11,
				"unknown-old": 14,
				"running-old": 15,
				"ended-recent": 13,
				"cancelled-old": 24,
				"movie-released": 16,
				"ended-upcoming": 17,
				"ended-week-ago": 157,
				"movie-unmonitored": 500,
				"movie-never-checked": null,
			};
			const ids = Object.keys(checkedHoursAgo);
			yield* linkToLibrary(
				"owner",
				"media-monitoring",
				ids.filter((id) => id !== "movie-unmonitored"),
			);
			for (const [id, hours] of Object.entries(checkedHoursAgo)) {
				const checked = {
					externalId: id,
					providerId: "provider",
					populatedAt: hours === null ? null : hoursBefore(hours),
				};
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({ id, name: id, entitySchemaSlug: "movie" })
						.onConflictDoUpdate({ set: checked, target: tables.entity.id }),
				);
			}

			const recipe = mediaMonitoringSweepRecipe(mediaReference);
			const pages: string[][] = [];
			let after: string | undefined;
			do {
				const page = yield* executeRecipe(
					"owner",
					recipe,
					{ startedAt: startedAt.toISOString() },
					{ targets: { limit: 3, ...(after === undefined ? {} : { after }) } },
				);
				pages.push(page.items.map(({ entityId }) => entityId));
				after = page.nextCursor ?? undefined;
			} while (after !== undefined);

			expect(pages).toEqual([
				["movie-never-checked", "ended-week-ago", "ended-upcoming"],
				["movie-released", "running-old", "unknown-old"],
				["ended-recent"],
			]);
		}),
);
