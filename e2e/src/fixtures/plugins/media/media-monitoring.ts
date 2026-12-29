import {
	mediaMonitoringDisableContract,
	mediaMonitoringEnableContract,
} from "@ryot-io/media-plugin/contracts/operation-contracts";
import { mediaMonitoringStatusQuery } from "@ryot-io/media-plugin/shared/media-monitoring-operations";
import { declaredQuerySource } from "@ryot-io/media-plugin/shared/plugin-identity";
import { and, column, eq, join, literal, table } from "@ryot-io/ryotql";
import { Effect } from "effect";

import type { Client } from "~/fixtures/kernel/auth";
import { getApiClient } from "~/fixtures/kernel/contract-client";
import { getEntity, setEntityPopulatedAt } from "~/fixtures/kernel/entities";
import { invokeOperation } from "~/fixtures/kernel/operations";
import { pollUntil } from "~/fixtures/kernel/polling";
import { countRecipe, executeRyotQL, executeRyotQLRecipe } from "~/fixtures/kernel/ryotql";
import { assertCondition } from "~/support/assertions";

import { findMediaEntitySchema, mediaFixtureInstallation } from "./entity-schemas";

/** Sets the title's last check long back. A stored check only moves forward, so it is cleared first. */
export const makeMonitoringDue = (client: Client, entityId: string) =>
	Effect.forEach(
		[null, "2020-01-01T00:00:00.000Z"],
		(populatedAt) => setEntityPopulatedAt(entityId, populatedAt, "full", client.target),
		{ discard: true },
	);

export const triggerCronAndWaitForEntity = (auth: { client: Client }, entityId: string) =>
	Effect.gen(function* () {
		yield* makeMonitoringDue(auth.client, entityId);
		const previousPopulatedAt = (yield* getEntity(auth.client, entityId)).populatedAt;
		const pluginId = (yield* mediaFixtureInstallation(auth.client.target)).id;
		const cron = yield* getApiClient(auth.client.target).adminCall((c) =>
			c.testSupport.triggerPluginCron({ payload: { pluginId, cronSlug: "media-monitoring" } }),
		);
		assertCondition(cron.status === "executed", "Media monitoring cron failed");
		yield* pollUntil(
			"media monitoring entity refresh",
			getEntity(auth.client, entityId).pipe(
				Effect.map((entity) =>
					entity.populatedAt !== previousPopulatedAt ? entity.populatedAt : null,
				),
			),
		);
		return cron.result;
	});

export const getMediaMonitoringStatus = (client: Client, entityId: string) =>
	executeRyotQL(client, {
		arguments: { entityIds: [entityId] },
		source: declaredQuerySource("media-monitoring-status"),
	}).pipe(
		Effect.flatMap((response) =>
			Effect.fromResult(mediaMonitoringStatusQuery.decode(response)).pipe(Effect.orDie),
		),
		Effect.flatMap(({ items }) => singleResult(items.items)),
	);

export const enableMediaMonitoring = (client: Client, entityId: string) =>
	invokeOperation(client, mediaMonitoringEnableContract, { entityIds: [entityId] }).pipe(
		Effect.flatMap(({ results }) => singleResult(results)),
	);

export const disableMediaMonitoring = (client: Client, entityId: string) =>
	invokeOperation(client, mediaMonitoringDisableContract, { entityIds: [entityId] }).pipe(
		Effect.flatMap(({ results }) => singleResult(results)),
	);

const singleResult = <Result>(results: readonly Result[]): Effect.Effect<Result> =>
	results[0]
		? Effect.succeed(results[0])
		: Effect.die("Media monitoring returned no aligned result");

export const countMediaMonitoringRelationships = (input: {
	client: Client;
	entityId: string;
	entitySchemaSlug: string;
}) =>
	Effect.gen(function* () {
		const { pluginId } = yield* findMediaEntitySchema(input.client, input.entitySchemaSlug);
		const relationship = table("relationship", "relationship");
		const media = table("entity", "media");
		const mediaLibrary = table("entity", "mediaLibrary");
		return yield* executeRyotQLRecipe(
			input.client,
			countRecipe(relationship, {
				joins: [
					join("inner", media, eq(column(relationship, "sourceEntityId"), column(media, "id"))),
					join(
						"inner",
						mediaLibrary,
						eq(column(relationship, "targetEntityId"), column(mediaLibrary, "id")),
					),
				],
				where: and(
					eq(column(relationship, "relationshipSchemaSlug"), literal("media-monitoring")),
					eq(column(relationship, "relationshipSchemaPluginId"), literal(pluginId)),
					eq(column(media, "id"), literal(input.entityId)),
					eq(column(media, "entitySchemaSlug"), literal(input.entitySchemaSlug)),
					eq(column(media, "entitySchemaPluginId"), literal(pluginId)),
					eq(column(mediaLibrary, "entitySchemaSlug"), literal("media-library")),
					eq(column(mediaLibrary, "entitySchemaPluginId"), literal(pluginId)),
				),
			}),
			{},
		);
	});
