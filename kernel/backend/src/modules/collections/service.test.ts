import { expect } from "bun:test";

import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	type CollectionField,
	decodeCollectionFields,
} from "@ryot-io/contract/modules/collections/fields";
import {
	CollectionBadRequest,
	CollectionNotFound,
	type CreateMembershipBody,
} from "@ryot-io/contract/modules/collections/schemas";
import {
	EntityBadRequest,
	EntityNotFound,
	type ListedEntity,
} from "@ryot-io/contract/modules/entities/schemas";
import { EventBadRequest } from "@ryot-io/contract/modules/events/schemas";
import {
	AutomationExecutionId,
	EntityId,
	EntitySchemaSlug,
	EventSchemaSlug,
	PluginConfigRevisionId,
	PluginId,
	PluginPackageId,
	PluginRevisionId,
	RelationshipId,
	RelationshipSchemaSlug,
	SandboxScriptId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { scriptsDigestOf } from "@ryot-io/sandbox/host/executor.test-support";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { layer, withLayer } from "@ryot-io/testing/effect-test";
import { stringMatching } from "@ryot-io/testing/matchers";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { Context, Effect, Layer, Ref, Result } from "effect";

import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { fakeCommit } from "#modules/changes/change-sets.test-support";
import type { Changes, RelationshipEvent } from "#modules/changes/changes";
import { CommitConflict } from "#modules/changes/conflict";
import { type CommitResult, emptyCommitResult } from "#modules/changes/receipts";
import { ChangeSets } from "#modules/changes/service";
import { makeDefinitionRepositoryTestLayer } from "#modules/definitions/repository.test-support";
import { EntitiesRepository } from "#modules/entities/repository";
import type { DomainLifecycleCommand } from "#modules/entities/write-context";
import { mutationAdmissionTestLayer } from "#modules/mutations/admission.test-support";
import type { RelationshipWriteResult } from "#modules/relationships/mutation-support";
import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import type { MockOverrides } from "#testing/effect";

import { CollectionsRepository } from "./repository";
import { CollectionsService } from "./service";

const now = "2026-06-14T00:00:00.000Z";
const user: CurrentUserValue = {
	image: null,
	name: "Test User",
	email: "user@example.com",
	id: UserId.make("user-id"),
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		ratingScale: "hundred",
		disableIntegrations: false,
	},
};
const collectionId = EntityId.make("collection-id");
const entityId = EntityId.make("entity-id");
const relationshipId = RelationshipId.make("relationship-id");
const collectionEntity = {
	createdAt: now,
	updatedAt: now,
	properties: {},
	id: collectionId,
	externalId: null,
	providerId: null,
	name: "Favorites",
	populatedAt: null,
	entitySchemaPluginId: null,
	entitySchemaSlug: EntitySchemaSlug.make("collection"),
};
const membership = {
	createdAt: now,
	properties: {},
	wasInserted: true,
	id: relationshipId,
	sourceEntityId: entityId,
	targetEntityId: collectionId,
	relationshipSchemaPluginId: null,
	relationshipSchemaSlug: RelationshipSchemaSlug.make("member-of"),
};
const memberOfSchema = {
	pluginId: null,
	slug: "member-of",
	sourceEntitySchemaSlug: null,
	targetEntitySchemaSlug: null,
	name: { key: "test.member-of" },
	propertiesSchema: { fields: {}, unknownKeys: "passthrough" as const },
};
const addEventSchema = {
	pluginId: null,
	slug: "add-entity-to-collection",
	propertiesSchema: { fields: {} },
	name: { key: "test.add-entity-to-collection" },
};
const removeEventSchema = {
	pluginId: null,
	propertiesSchema: { fields: {} },
	slug: "remove-entity-from-collection",
	name: { key: "test.remove-entity-from-collection" },
};
const noteFields = [{ key: "note", type: "text", label: "Note", required: false }];
const noteCollection = {
	...collectionEntity,
	properties: { description: "Notes", membershipFields: noteFields },
};

const committedRelationship: RelationshipWriteResult = {
	operation: "create",
	relationship: { ...membership, updatedAt: now },
};
const committedDeletion: RelationshipWriteResult = {
	operation: "delete",
	relationship: {
		...membership,
		updatedAt: now,
		wasInserted: false,
		properties: { rank: 3, note: "kept" },
	},
};
const mockCollections = Layer.mock(CollectionsRepository);

type EntityDeleteCall = readonly [
	NonNullable<NonNullable<Changes["entities"]>["deletes"]>,
	DomainLifecycleCommand,
];
type EntityWrite = NonNullable<Changes["entity"]> & {
	readonly userId: null | UserId;
	readonly lifecycle: DomainLifecycleCommand;
};
type RecordedEvent = {
	readonly event: RelationshipEvent;
	readonly command: DomainLifecycleCommand;
	readonly properties: Readonly<Record<string, unknown>>;
};

type RelationshipWrite = NonNullable<NonNullable<Changes["relationships"]>["ensures"]>[number] & {
	readonly userId: null | UserId;
	readonly mode: "ensure" | "upsert";
};

class CollectionCalls extends Context.Service<
	CollectionCalls,
	{
		readonly eventCreates: Effect.Effect<ReadonlyArray<RecordedEvent>>;
		readonly createdEntities: Effect.Effect<ReadonlyArray<EntityWrite>>;
		readonly updatedEntities: Effect.Effect<ReadonlyArray<EntityWrite>>;
		readonly deletedEntities: Effect.Effect<ReadonlyArray<EntityDeleteCall>>;
		readonly relationshipInputs: Effect.Effect<ReadonlyArray<RelationshipWrite>>;
		readonly lifecycleCommands: Effect.Effect<Readonly<Record<string, DomainLifecycleCommand>>>;
	}
>()("@ryot-io/kernel-backend/modules/collections/service.test/CollectionCalls") {}

const membershipExecutionId = "membership-execution-id";

const membershipEvent = (eventSchemaSlug: EventSchemaSlug, itemIdentity: string) => ({
	eventSchemaSlug,
	kernelCollection: true,
	relationship: itemIdentity,
	itemIdentity: `${itemIdentity}:membership-event`,
	entity: { kind: "existing", entityId: collectionId },
});

const makeServiceLayer = (
	options: {
		readonly workflow?: { readonly eventFailure?: true };
		readonly collections?: MockOverrides<typeof mockCollections>;
		readonly relationships?: {
			readonly write?: Effect.Effect<RelationshipWriteResult>;
			readonly deleteById?: Effect.Effect<RelationshipWriteResult>;
		};
		readonly entities?: {
			readonly deleteByIds?: () => Effect.Effect<ReadonlyArray<EntityId>, EntityNotFound>;
			readonly create?: (input: EntityWrite) => Effect.Effect<ListedEntity, EntityBadRequest>;
			readonly update?: (
				input: EntityWrite,
			) => Effect.Effect<ListedEntity, CommitConflict | EntityBadRequest>;
		};
	} = {},
) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const createdEntities = yield* Ref.make<ReadonlyArray<EntityWrite>>([]);
			const updatedEntities = yield* Ref.make<ReadonlyArray<EntityWrite>>([]);
			const deletedEntities = yield* Ref.make<ReadonlyArray<EntityDeleteCall>>([]);
			const relationshipInputs = yield* Ref.make<ReadonlyArray<RelationshipWrite>>([]);
			const eventCreates = yield* Ref.make<ReadonlyArray<RecordedEvent>>([]);
			const lifecycleCommands = yield* Ref.make<Readonly<Record<string, DomainLifecycleCommand>>>(
				{},
			);
			const recordCommand = (operation: string, command: DomainLifecycleCommand) =>
				Ref.update(lifecycleCommands, (all) => ({ ...all, [operation]: command }));
			const entities = {
				deleteByIds: () => Effect.succeed([collectionId]),
				create: (_input: EntityWrite) => Effect.succeed<ListedEntity>(collectionEntity),
				update: (_input: EntityWrite) => Effect.succeed<ListedEntity>(collectionEntity),
				...options.entities,
			};
			const commitEntity = (
				changes: Changes,
				lifecycle: DomainLifecycleCommand,
				userId: null | UserId,
			) => {
				if (changes.entity) {
					const write = { ...changes.entity, userId, lifecycle };
					const created = changes.entity.target.kind === "create";
					return Ref.update(created ? createdEntities : updatedEntities, (all) => [
						...all,
						write,
					]).pipe(
						Effect.andThen(created ? entities.create(write) : entities.update(write)),
						Effect.map((entity): CommitResult => ({
							...emptyCommitResult,
							entities: [{ entity, itemIdentity: lifecycle.itemIdentity }],
						})),
					);
				}
				const deletes = changes.entities?.deletes ?? [];
				return Ref.update(deletedEntities, (all): ReadonlyArray<EntityDeleteCall> => [
					...all,
					[deletes, lifecycle],
				]).pipe(
					Effect.andThen(entities.deleteByIds()),
					Effect.map((deleted): CommitResult => ({ ...emptyCommitResult, deleted })),
				);
			};
			const relationships = {
				write: Effect.succeed(committedRelationship),
				deleteById: Effect.succeed(committedDeletion),
				...options.relationships,
			};
			const workflow = options.workflow ?? {};
			const commitRelationships = Effect.fnUntraced(function* (
				userId: null | UserId,
				part: NonNullable<Changes["relationships"]>,
				lifecycle: DomainLifecycleCommand,
			) {
				const ensured = part.ensures?.[0];
				const write = ensured ?? part.upserts?.[0];
				const result = yield* write ? relationships.write : relationships.deleteById;
				const recorded = (part.events ?? []).flatMap((event) => {
					const properties = event.properties(result);
					return properties === null ? [] : [{ event, properties, command: lifecycle }];
				});
				if (recorded.length > 0 && workflow.eventFailure) {
					return yield* new EventBadRequest({ reason: { code: "mutation-conflict" } });
				}
				if (write) {
					yield* Ref.update(relationshipInputs, (all) => [
						...all,
						{ ...write, userId, mode: ensured ? ("ensure" as const) : ("upsert" as const) },
					]);
				}
				yield* recordCommand(write ? "relationships.write" : "relationships.deleteById", lifecycle);
				yield* Ref.update(eventCreates, (all) => [...all, ...recorded]);
				return {
					...emptyCommitResult,
					relationships: [{ ...result, itemIdentity: lifecycle.itemIdentity }],
				} satisfies CommitResult;
			});
			const dependencies = Layer.mergeAll(
				Layer.mock(EntitiesRepository)({}),
				mockCollections({
					findMembership: () => Effect.succeed(null),
					findCollectionsByNameForUser: () => Effect.succeed([]),
					getCollectionById: () => Effect.succeed(collectionEntity),
					getEntityForMembership: () =>
						Effect.succeed({
							id: entityId,
							userId: user.id,
							entitySchemaSlug: "record",
							entitySchemaPluginId: "foreign-plugin",
						}),
					...options.collections,
				}),
				makeDefinitionRepositoryTestLayer({
					findGlobalRelationshipSchema: () => Effect.succeed(memberOfSchema),
					findGlobalEntitySchema: () =>
						Effect.succeed({
							pluginId: null,
							icon: "collection",
							slug: "collection",
							mergeIdentityProperties: [],
							name: { key: "test.collection" },
							propertiesSchema: { fields: {} },
							eventSchemas: {
								[addEventSchema.slug]: addEventSchema,
								[removeEventSchema.slug]: removeEventSchema,
							},
						}),
				}),
				Layer.mock(ChangeSets)({
					commit: fakeCommit(({ changes, command: lifecycle, options: { writer } }) => {
						const userId = writer.kind === "kernel" ? writer.scopeUserId : null;
						return changes.relationships
							? commitRelationships(userId, changes.relationships, lifecycle)
							: commitEntity(changes, lifecycle, userId);
					}),
				}),
				Layer.succeed(CollectionCalls, {
					eventCreates: Ref.get(eventCreates),
					createdEntities: Ref.get(createdEntities),
					updatedEntities: Ref.get(updatedEntities),
					deletedEntities: Ref.get(deletedEntities),
					lifecycleCommands: Ref.get(lifecycleCommands),
					relationshipInputs: Ref.get(relationshipInputs),
				}),
			);
			return CollectionsService.layer.pipe(
				Layer.provideMerge(dependencies),
				Layer.provideMerge(mutationAdmissionTestLayer),
			);
		}),
	);

const command = (
	executionId: string,
	itemIdentity = "collection:add-membership",
): DomainLifecycleCommand => ({
	...rootLifecycleCommand({
		itemIdentity,
		source: "api",
		occurredAt: now,
		lane: "interactive",
		accountUserId: user.id,
		initiator: { id: user.id, kind: "user" },
		executionId: AutomationExecutionId.make(executionId),
	}),
	writeContext: null,
});

const sandboxWriteContext = {
	providerId: null,
	scriptSlug: "collection",
	contentHash: "collection-hash",
	subject: { type: "user", userId: user.id },
	metadata: { kind: "workflow", runtimeImports: [] },
	scriptId: SandboxScriptId.make("collection-script"),
	pluginRevision: {
		scope: "user",
		ownerId: user.id,
		configSchema: { fields: {} },
		userBootstrapScriptSlugs: [],
		id: PluginId.make("collection-plugin"),
		workflowScripts: { collection: "collection-hash" },
		packageId: PluginPackageId.make("test/collections"),
		revisionId: PluginRevisionId.make("collection-revision"),
		scriptsDigest: scriptsDigestOf({ collection: "collection-hash" }),
		configRevisionId: PluginConfigRevisionId.make("collection-config"),
	},
} satisfies ScriptExecutionPrincipal;

const runMembershipWorkflow = (
	options: {
		readonly properties?: unknown;
		readonly operation?: "add" | "remove";
		readonly lifecycle?: DomainLifecycleCommand;
		readonly mode?: CreateMembershipBody["mode"];
	} = {},
) =>
	Effect.flatMap(CollectionsService, (collections) => {
		const lifecycle = options.lifecycle ?? command(membershipExecutionId);
		return options.operation === "remove"
			? collections.removeFromCollection(user, { entityId, collectionId }, lifecycle)
			: collections.addToCollection(
					user,
					{
						entityId,
						collectionId,
						...(options.mode === undefined ? {} : { mode: options.mode }),
						...(options.properties === undefined ? {} : { properties: options.properties }),
					},
					lifecycle,
				);
	});

const createCommand = command("collection:create", "collection:create");
const updateCommand = command("collection:update", "collection:update");
const deleteCommand = command("collection:delete", "collection:delete");

const allFields: ReadonlyArray<CollectionField> = [
	{ type: "text", label: "Text", required: true, description: "Text", defaultValue: "kept" },
	{ type: "number", label: "Number", required: false, defaultValue: 4.5 },
	{ type: "boolean", required: false, label: "Boolean", defaultValue: false },
	{ type: "date", label: "Date", required: false, defaultValue: "2026-01-01" },
	{ required: false, type: "datetime", label: "Datetime", defaultValue: "2026-01-01T00:00:00Z" },
	{ type: "choice", label: "Choice", required: false, defaultValue: "B", choices: ["A", "B"] },
	{
		label: "Multi",
		required: false,
		choices: ["A", "B"],
		defaultValue: ["B"],
		type: "multi-choice",
	},
	{ label: "List", required: false, type: "text-list", defaultValue: ["kept"] },
];

const propertyRecord = (properties: unknown): Record<string, unknown> =>
	isObjectRecord(properties) ? properties : {};

withLayer(() =>
	Layer.unwrap(
		Effect.gen(function* () {
			const properties = yield* Ref.make<Record<string, unknown>>({});
			return makeServiceLayer({
				collections: {
					getCollectionById: () =>
						Ref.get(properties).pipe(
							Effect.map((stored) => ({ ...collectionEntity, properties: stored })),
						),
				},
				entities: {
					create: (input) =>
						Ref.set(properties, propertyRecord(input.properties)).pipe(
							Effect.as<ListedEntity>(collectionEntity),
						),
					update: (input) =>
						Ref.set(properties, propertyRecord(input.properties)).pipe(
							Effect.as<ListedEntity>(collectionEntity),
						),
				},
			});
		}),
	),
).effect(
	"reloads and edits every persisted field type, retaining order, defaults and description intent",
	() =>
		Effect.gen(function* () {
			const service = yield* CollectionsService;
			const calls = yield* CollectionCalls;
			yield* service.create(user, { fields: allFields, name: "All fields" }, createCommand);
			const [created] = yield* calls.createdEntities;
			const stored = Result.getOrThrow(
				decodeCollectionFields(propertyRecord(created?.properties)["membershipFields"]),
			);
			expect(stored).toEqual(
				allFields.map((field) => Object.assign({ key: field.label.toLowerCase() }, field)),
			);
			yield* service.update(
				user,
				{ collectionId, description: null, name: "All fields", fields: stored.toReversed() },
				updateCommand,
			);
			const [updated] = yield* calls.updatedEntities;
			expect(updated?.properties).toEqual({ membershipFields: stored.toReversed() });
			yield* runMembershipWorkflow();
			const [member] = yield* calls.relationshipInputs;
			expect(member?.properties).toEqual({
				number: 4.5,
				choice: "B",
				text: "kept",
				multi: ["B"],
				boolean: false,
				list: ["kept"],
				date: "2026-01-01",
				datetime: "2026-01-01T00:00:00Z",
			});
		}),
);

const updatePayload = {
	collectionId,
	name: "Renamed",
	description: "Fresh description",
	fields: [{ label: "Rating", required: false, type: "number" as const }],
};

layer(makeServiceLayer())((test) => {
	test.effect("rejects reserved, invented, and unsupported member fields on create", () =>
		Effect.gen(function* () {
			const service = yield* CollectionsService;
			const calls = yield* CollectionCalls;
			const before = yield* calls.createdEntities;
			const create = (fields: Parameters<typeof service.create>[1]["fields"]) =>
				Effect.exit(service.create(user, { fields, name: "Fields" }, createCommand));
			assertExitFails(
				yield* create([{ key: "rank", label: "Rank", type: "number", required: false }]),
				new CollectionBadRequest({
					reason: { code: "reserved-field-key", paths: [["fields", "0", "key"]] },
				}),
			);
			assertExitFails(
				yield* create([{ type: "text", label: "Note", key: "invented", required: false }]),
				new CollectionBadRequest({
					reason: { code: "invalid-fields", paths: [["fields", "0", "key"]] },
				}),
			);
			assertExitFails(
				yield* create([
					{ type: "choice", label: "Format", required: false },
					{ type: "text", label: "Note", choices: ["a"], required: false },
					{ label: " ", type: "text", required: false },
					{ label: "Tags", required: false, type: "multi-choice", choices: ["a", " a"] },
					{ label: "Count", type: "number", required: false, defaultValue: "many" },
				]),
				new CollectionBadRequest({
					reason: {
						code: "invalid-fields",
						paths: [
							["fields", "0", "choices"],
							["fields", "1", "choices"],
							["fields", "2", "label"],
							["fields", "3", "choices"],
						],
					},
				}),
			);
			assertExitFails(
				yield* create([{ label: "Count", type: "number", required: false, defaultValue: "many" }]),
				new CollectionBadRequest({
					reason: { code: "invalid-fields", paths: [["fields", "0", "defaultValue"]] },
				}),
			);
			expect(yield* calls.createdEntities).toEqual(before);
		}),
	);

	test.effect("preserves sandbox authority for membership definition writes", () =>
		Effect.gen(function* () {
			const calls = yield* CollectionCalls;
			yield* runMembershipWorkflow({
				lifecycle: {
					...command("sandbox-membership-execution", "collection:add-membership"),
					writeContext: sandboxWriteContext,
				},
			});
			const relationshipCommand = (yield* calls.lifecycleCommands)["relationships.write"];
			expect(relationshipCommand).toMatchObject({
				kernelCollection: true,
				writeContext: sandboxWriteContext,
			});
		}),
	);

	test.effect("rejects client ranks and unknown member keys, including without fields", () =>
		Effect.gen(function* () {
			const calls = yield* CollectionCalls;
			const before = yield* calls.relationshipInputs;
			for (const properties of [{ rank: -100 }, { anything: "value" }]) {
				assertExitFails(
					yield* Effect.exit(runMembershipWorkflow({ properties })),
					new CollectionBadRequest({
						reason: {
							code: "invalid-membership-properties",
							paths: [[Object.keys(properties)[0] ?? ""]],
						},
					}),
				);
			}
			expect(yield* calls.relationshipInputs).toEqual(before);
		}),
	);
});

withLayer(() =>
	makeServiceLayer({
		entities: {
			create: () =>
				Effect.fail(new EntityBadRequest({ reason: { code: "duplicate-collection-name" } })),
			update: () =>
				Effect.fail(new EntityBadRequest({ reason: { code: "duplicate-collection-name" } })),
		},
	}),
).effect("maps a concurrent duplicate-name write to name-taken", () =>
	Effect.gen(function* () {
		const service = yield* CollectionsService;
		const taken = new CollectionBadRequest({ reason: { field: "name", code: "name-taken" } });
		assertExitFails(
			yield* Effect.exit(service.create(user, { name: "Favorites" }, createCommand)),
			taken,
		);
		assertExitFails(yield* Effect.exit(service.update(user, updatePayload, updateCommand)), taken);
	}),
);

withLayer(() =>
	makeServiceLayer({
		collections: {
			getCollectionById: () => Effect.succeed(noteCollection),
			findCollectionsByNameForUser: () => Effect.succeed([noteCollection]),
		},
	}),
).effect("replaces fields wholesale with an owner guard and the read as the expectation", () =>
	Effect.gen(function* () {
		yield* (yield* CollectionsService).update(
			user,
			{
				collectionId,
				name: "Favorites",
				description: null,
				fields: [
					{ key: "note", type: "text", required: true, label: "Comment" },
					{ label: "Note", type: "boolean", required: false },
				],
			},
			updateCommand,
		);
		const calls = yield* CollectionCalls;
		const [input] = yield* calls.updatedEntities;
		expect(input).toMatchObject({
			userId: user.id,
			lifecycle: { kernelCollection: true },
			entitySchemaSlug: collectionEntity.entitySchemaSlug,
			target: {
				kind: "update",
				entityId: collectionId,
				expected: { updatedAt: now, name: "Favorites", properties: noteCollection.properties },
			},
			properties: {
				membershipFields: [
					{ key: "note", type: "text", required: true, label: "Comment" },
					{
						label: "Note",
						type: "boolean",
						required: false,
						key: stringMatching(/^note-[0-9a-f]{6}$/),
					},
				],
			},
		});
		expect(input?.properties).not.toHaveProperty("description");
		expect(yield* calls.relationshipInputs).toEqual([]);
	}),
);

withLayer(() =>
	makeServiceLayer({
		entities: {
			update: () =>
				Effect.fail(
					new CommitConflict({ reason: { code: "entity-stale", entityId: collectionId } }),
				),
		},
	}),
).effect("reports a collection changed since it was read as stale", () =>
	Effect.gen(function* () {
		assertExitFails(
			yield* Effect.exit((yield* CollectionsService).update(user, updatePayload, updateCommand)),
			new CollectionBadRequest({ reason: { collectionId, code: "collection-stale" } }),
		);
	}),
);

const harness = withLayer(makeServiceLayer);

harness.effect("deletes only the caller's kernel collection through the entity delete path", () =>
	Effect.gen(function* () {
		const result = yield* (yield* CollectionsService).delete(user, { collectionId }, deleteCommand);
		expect(result).toEqual({ id: collectionId });
		const [[deletes, lifecycle] = []] = yield* (yield* CollectionCalls).deletedEntities;
		expect(deletes).toEqual([
			{ entityId: collectionId, entitySchemaSlug: collectionEntity.entitySchemaSlug },
		]);
		expect(lifecycle).toMatchObject({ kernelCollection: true, itemIdentity: "collection:delete" });
	}),
);

withLayer(() =>
	makeServiceLayer({
		entities: {
			deleteByIds: () =>
				Effect.fail(
					new EntityNotFound({ reason: { entityId: collectionId, code: "entity-not-found" } }),
				),
		},
	}),
).effect("reports foreign, global, and non-collection ids as missing on delete", () =>
	Effect.gen(function* () {
		assertExitFails(
			yield* Effect.exit((yield* CollectionsService).delete(user, { collectionId }, deleteCommand)),
			new CollectionNotFound({ reason: { collectionId, code: "collection-not-found" } }),
		);
	}),
);

withLayer(() =>
	makeServiceLayer({
		relationships: {
			write: Effect.succeed({
				operation: "noop" as const,
				relationship: { ...membership, updatedAt: now, wasInserted: false },
			}),
		},
	}),
).effect("does not dispatch an added event for an existing membership", () =>
	Effect.gen(function* () {
		const result = yield* runMembershipWorkflow({ mode: "add-if-absent" });
		const [relationshipInput] = yield* (yield* CollectionCalls).relationshipInputs;
		expect(result.memberOf.id).toBe(relationshipId);
		expect(relationshipInput?.mode).toBe("ensure");
		expect(yield* (yield* CollectionCalls).eventCreates).toEqual([]);
	}),
);

harness.effect("accepts cross-plugin collection members with the kernel membership schema", () =>
	Effect.gen(function* () {
		const calls = yield* CollectionCalls;
		yield* runMembershipWorkflow();
		const membershipCommand = (yield* calls.lifecycleCommands)["relationships.write"];
		const [relationshipInput] = yield* calls.relationshipInputs;
		expect(relationshipInput).toMatchObject({
			kernelCollection: true,
			relationshipSchemaSlug: RelationshipSchemaSlug.make("member-of"),
		});
		const [created] = yield* calls.eventCreates;
		expect(created).toMatchObject({
			command: membershipCommand,
			properties: {
				entityId,
				relationshipId,
				relationshipProperties: {},
				entitySchemaSlug: "record",
			},
			event: {
				...membershipEvent(EventSchemaSlug.make(addEventSchema.slug), "collection:add-membership"),
				occurredAt: membershipCommand?.occurredAt,
			},
		});
	}),
);

withLayer(() =>
	makeServiceLayer({
		collections: { findMembership: () => Effect.succeed({ properties: {}, id: relationshipId }) },
	}),
).effect("removes a membership durably and records the removal event", () =>
	Effect.gen(function* () {
		const lifecycle = command(membershipExecutionId, "collection:remove-membership");
		const result = yield* runMembershipWorkflow({ lifecycle, operation: "remove" });
		const calls = yield* CollectionCalls;
		const commands = yield* calls.lifecycleCommands;
		const relationshipCommand = commands["relationships.deleteById"];
		expect(result).toEqual<unknown>({
			memberOf: {
				createdAt: now,
				updatedAt: now,
				id: relationshipId,
				sourceEntityId: entityId,
				targetEntityId: collectionId,
				relationshipSchemaPluginId: null,
				properties: { rank: 3, note: "kept" },
				relationshipSchemaSlug: RelationshipSchemaSlug.make("member-of"),
			},
		});
		expect(relationshipCommand).toMatchObject({ writeContext: null, kernelCollection: true });
		const [created] = yield* calls.eventCreates;
		expect(created).toMatchObject({
			command: relationshipCommand,
			properties: { relationshipId, relationshipProperties: { rank: 3, note: "kept" } },
			event: membershipEvent(
				EventSchemaSlug.make(removeEventSchema.slug),
				"collection:remove-membership",
			),
		});
	}),
);

withLayer(() =>
	makeServiceLayer({
		workflow: { eventFailure: true },
		collections: { findMembership: () => Effect.succeed({ properties: {}, id: relationshipId }) },
	}),
).effect("fails a removal whose event fails without deleting its membership", () =>
	Effect.gen(function* () {
		const exit = yield* Effect.exit(
			runMembershipWorkflow({
				operation: "remove",
				lifecycle: command(membershipExecutionId, "collection:remove-membership"),
			}),
		);
		assertExitFails(
			exit,
			new CollectionBadRequest({ reason: { code: "membership-event-failed" } }),
		);
		expect(yield* (yield* CollectionCalls).lifecycleCommands).toEqual({});
	}),
);

const catastrophicPattern = "^(a+)+$";

for (const [name, membershipFields] of [
	[
		"a user-supplied pattern",
		[
			{
				key: "note",
				type: "text",
				label: "Note",
				required: false,
				validation: { pattern: catastrophicPattern },
			},
		],
	],
	[
		"dynamic choices",
		[
			{
				key: "format",
				type: "choice",
				label: "Format",
				required: false,
				choices: { kind: "dynamic", source: "formats" },
			},
		],
	],
	["an undecodable value", { fields: "not-an-object" }],
] as const) {
	layer(
		makeServiceLayer({
			collections: {
				getCollectionById: () =>
					Effect.succeed({ ...collectionEntity, properties: { membershipFields } }),
			},
		}),
	)((test) => {
		test.effect(`rejects members of a stored schema with ${name} without evaluating it`, () =>
			Effect.gen(function* () {
				assertExitFails(
					yield* Effect.exit(
						runMembershipWorkflow({ properties: { format: "x", note: `${"a".repeat(64)}!` } }),
					),
					new CollectionBadRequest({ reason: { code: "invalid-collection-schema" } }),
				);
				expect(yield* (yield* CollectionCalls).relationshipInputs).toEqual([]);
			}),
		);
		test.effect(`rejects editing stored fields with ${name}`, () =>
			Effect.gen(function* () {
				assertExitFails(
					yield* Effect.exit(
						(yield* CollectionsService).update(user, updatePayload, updateCommand),
					),
					new CollectionBadRequest({ reason: { code: "invalid-collection-schema" } }),
				);
				expect(yield* (yield* CollectionCalls).updatedEntities).toEqual([]);
			}),
		);
	});
}
