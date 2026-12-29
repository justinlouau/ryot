import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	castDate,
	coalesce,
	column,
	dateAdd,
	defineRecipe,
	eq,
	exists,
	gt,
	inArray,
	isNotNull,
	isNull,
	kebabCase,
	literal,
	lt,
	neq,
	not,
	or,
	parameters,
	propertyText,
	schemaOwnerPredicate,
	selectedField,
	selectedInclude,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import {
	endedProductionStatuses,
	episodicEpisodeQuery,
	occursAt,
	showEpisodicKindConfig,
} from "../../shared/lifecycle-expressions";
import { mediaMonitoringParameters } from "../../shared/media-monitoring-operations";
import { mediaMonitorableEntitySchemaSlugs } from "../../shared/media-schema-slugs";
import { catalogMessage } from "../../shared/messages.generated";

const providerBackedFilter = (entity: ReturnType<typeof table>) =>
	and(
		eq(column(entity, "ownership"), literal("global")),
		isNotNull(column(entity, "externalId")),
		isNotNull(column(entity, "providerId")),
		inArray(
			column(entity, "entitySchemaSlug"),
			mediaMonitorableEntitySchemaSlugs.map((slug) => literal(slug)),
		),
	);

const targetSelection = (entity: ReturnType<typeof table>) => ({
	entityId: selectedField(column(entity, "id"), Schema.String),
	externalId: selectedField(column(entity, "externalId"), Schema.String),
	providerId: selectedField(column(entity, "providerId"), Schema.String),
	entitySchemaSlug: selectedField(column(entity, "entitySchemaSlug"), Schema.String),
});

const monitoringRelationshipFilter = (
	entity: ReturnType<typeof table>,
	relationship: ReturnType<typeof table>,
) =>
	and(
		eq(column(relationship, "sourceEntityId"), column(entity, "id")),
		eq(column(relationship, "relationshipSchemaPluginId"), column(entity, "entitySchemaPluginId")),
		neq(column(relationship, "ownership"), literal("global")),
		eq(column(relationship, "relationshipSchemaSlug"), literal("media-monitoring")),
	);

export const mediaMonitoringTargetsRecipe = (reference: PluginIdentityReference) => {
	const entity = table("entity", "entity");
	const relationship = table("relationship", "monitoringRelationship");
	return defineRecipe({
		parameters: mediaMonitoringParameters.schema,
		map: ({ targets }) =>
			Result.succeed(
				targets.items.map((target) => ({
					entityId: target.entityId,
					externalId: target.externalId,
					providerId: target.providerId,
					entitySchemaSlug: target.entitySchemaSlug,
					monitoringLibraryId: target.monitoringLibraries.items[0]?.libraryEntityId ?? null,
				})),
			),
		queries: {
			targets: selectedRows(entity, {
				limit: 100,
				selection: targetSelection(entity),
				orderBy: [ascending(column(entity, "id"))],
				where: and(
					schemaOwnerPredicate(entity, "entitySchemaPluginId", reference),
					providerBackedFilter(entity),
					inArray(column(entity, "id"), mediaMonitoringParameters.list("entityIds")),
				),
				include: {
					monitoringLibraries: selectedInclude(relationship, {
						limit: 1,
						where: monitoringRelationshipFilter(entity, relationship),
						orderBy: [ascending(column(relationship, "targetEntityId"))],
						selection: {
							libraryEntityId: selectedField(column(relationship, "targetEntityId"), Schema.String),
						},
					}),
				},
			}),
		},
	});
};

// Shorter than a day and a week, so a title checked late in one sweep is due again in the sweep a day or
// a week after it.
const DAILY_CHECK_HOURS = 12;
const WEEKLY_CHECK_HOURS = 156;
// Longer than the days a release notification can still arrive late.
const RECENT_RELEASE_DAYS = 4;

const sweepParameters = parameters({
	fields: {
		startedAt: {
			type: "datetime",
			validation: { required: true },
			label: catalogMessage("query-parameter.from"),
			description: "When the sweep started; every page measures due titles from it",
		},
	},
});

/** Titles to check: every day, but a finished show with no recent or coming episode every week. */
const dueFilter = (entity: ReturnType<typeof table>) => {
	const startedAt = sweepParameters.value("startedAt");
	const checkedAt = column(entity, "populatedAt");
	const productionStatus = propertyText(entity, "productionStatus");
	const episode = table("entity", "recentEpisode");
	const episodes = episodicEpisodeQuery(
		showEpisodicKindConfig,
		entity,
		episode,
		"recent",
		"any",
		"all",
	);
	return or(
		isNull(checkedAt),
		lt(checkedAt, dateAdd(startedAt, -WEEKLY_CHECK_HOURS, "hour")),
		and(
			lt(checkedAt, dateAdd(startedAt, -DAILY_CHECK_HOURS, "hour")),
			or(
				neq(column(entity, "entitySchemaSlug"), literal(showEpisodicKindConfig.parentSchemaSlug)),
				isNull(productionStatus),
				not(
					inArray(
						kebabCase(productionStatus),
						endedProductionStatuses.map((status) => literal(status)),
					),
				),
				exists(episode, {
					joins: episodes.joins,
					where: and(
						episodes.where,
						gt(occursAt(episode), dateAdd(startedAt, -RECENT_RELEASE_DAYS, "day")),
					),
				}),
			),
		),
	);
};

/** Pages the due titles, longest unchecked first. */
export const mediaMonitoringSweepRecipe = (reference: PluginIdentityReference) => {
	const entity = table("entity", "entity");
	const relationship = table("relationship", "monitoringRelationship");
	return defineRecipe({
		parameters: sweepParameters.schema,
		map: ({ targets }) =>
			Result.succeed({ items: targets.items, nextCursor: targets.pageInfo.nextCursor }),
		queries: {
			targets: selectedRows(entity, {
				limit: 100,
				selection: targetSelection(entity),
				orderBy: [
					ascending(
						coalesce(column(entity, "populatedAt"), castDate(literal("1970-01-01T00:00:00.000Z"))),
					),
					ascending(column(entity, "id")),
				],
				where: and(
					schemaOwnerPredicate(entity, "entitySchemaPluginId", reference),
					providerBackedFilter(entity),
					dueFilter(entity),
					exists(relationship, { where: monitoringRelationshipFilter(entity, relationship) }),
				),
			}),
		},
	});
};
