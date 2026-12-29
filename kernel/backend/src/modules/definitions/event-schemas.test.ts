import { expect } from "bun:test";

import { definitionKey } from "@ryot-io/contract/modules/plugins/references";
import {
	EntitySchemaSlug,
	EventSchemaSlug,
	PluginId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { buildDefinitionSnapshot } from "@ryot-io/definitions/snapshot";
import { withLayer } from "@ryot-io/testing/effect-test";
import { Effect, Layer } from "effect";

import { makeDefinitionRepositoryTestLayer } from "#modules/definitions/repository.test-support";
import { makePluginRuntimeResolverTestLayer } from "#modules/plugins/catalog/runtime-resolver.test-support";
import { DatabaseSession } from "#platform/db/session";

import { EventSchemaReader } from "./event-schemas";

const privateOwner = PluginId.make("private-owner");
const shippedOwner = PluginId.make("shipped-owner");
const entitySchemaSlug = EntitySchemaSlug.make("shared-record");
const eventSchemaSlug = EventSchemaSlug.make("review");
const entityDefinition = (pluginSlug: string, pluginId: PluginId) => ({
	pluginId,
	icon: "record",
	slug: entitySchemaSlug,
	propertiesSchema: { fields: {} },
	name: { key: `test.${pluginSlug}-record` },
	eventSchemas: [
		{
			pluginId,
			slug: eventSchemaSlug,
			propertiesSchema: { fields: {} },
			name: { key: `test.${pluginSlug}-review` },
		},
	],
});
const snapshot = buildDefinitionSnapshot({
	savedViews: [],
	signalSchemas: [],
	calendarSources: [],
	relationshipSchemas: [],
	entitySchemas: [
		entityDefinition("private", privateOwner),
		entityDefinition("shipped", shippedOwner),
	],
});
const repositoryLayer = EventSchemaReader.layer.pipe(
	Layer.provideMerge(Layer.mock(DatabaseSession)({})),
	Layer.provideMerge(
		makeDefinitionRepositoryTestLayer({
			findUserEntitySchemas: (_userId, references) =>
				Effect.succeed(
					Object.fromEntries(
						references.flatMap((reference) => {
							const key = definitionKey("entity", reference.owner, reference.slug);
							const definition = snapshot.entitySchemas[key];
							return definition ? [[key, definition]] : [];
						}),
					),
				),
		}),
	),
	Layer.provideMerge(makePluginRuntimeResolverTestLayer()),
);

withLayer(repositoryLayer).effect(
	"resolves same-slug event schemas by their entity schema owner",
	() =>
		Effect.gen(function* () {
			const repository = yield* EventSchemaReader;
			expect(
				yield* repository.getScopeForUser({
					eventSchemaSlug,
					entitySchemaSlug,
					userId: UserId.make("owner"),
					entitySchemaPluginId: shippedOwner,
				}),
			).toMatchObject({ id: eventSchemaSlug, pluginId: shippedOwner });
			expect(
				yield* repository.getScopeForUser({
					eventSchemaSlug,
					entitySchemaSlug,
					userId: UserId.make("owner"),
					entitySchemaPluginId: privateOwner,
				}),
			).toMatchObject({ id: eventSchemaSlug, pluginId: privateOwner });
			expect(
				yield* repository.getScopeForUser({
					eventSchemaSlug,
					entitySchemaSlug,
					entitySchemaPluginId: null,
					userId: UserId.make("owner"),
				}),
			).toBeNull();
		}),
);
