import { expect } from "bun:test";

import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	ProviderEntityBadRequest,
	ProviderEntityNotFound,
} from "@ryot-io/contract/modules/entity-providers/schemas";
import { SandboxProviderId, SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { emptySandboxExecutionMetadata } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { withLayer } from "@ryot-io/testing/effect-test";
import { Cause, Context, Effect, Exit, Layer, Option, Predicate, Ref } from "effect";

import { ContentReportsRepository } from "#modules/content-reports/repository";
import { UnsupportedProviderOperationError } from "#modules/plugins/catalog/runtime-resolver";
import { makePluginRuntimeResolverTestLayer } from "#modules/plugins/catalog/runtime-resolver.test-support";
import { makeUserPrincipal } from "#modules/scripts/authorization/principal.test-support";
import type { ScriptCall } from "#modules/scripts/executions/calls";
import { scriptCallsLayer } from "#modules/scripts/executions/calls.test-support";
import type { SandboxExecutionResult } from "#modules/scripts/executions/result";
import { makeSandboxRepositoryTestLayer } from "#modules/scripts/registry/repository.test-support";

import { makeProviderEntitySearchService } from "./search-service";

const user = {
	image: null,
	name: "Test User",
	email: "user@example.com",
	id: UserId.make("user-1"),
	preferences: {
		weekStart: null,
		interfaceLocale: null,
		contentLanguage: null,
		reportingTimeZone: UTC,
		ratingScale: "hundred",
		disableIntegrations: false,
	},
} satisfies CurrentUserValue;

const providerId = SandboxProviderId.make("provider-1");
const provider = {
	id: providerId,
	pluginId: "records",
	createdAt: new Date(0),
	updatedAt: new Date(0),
	slug: "records.provider",
	rootEntitySchemaSlug: "record",
	pluginScope: "system" as const,
	information: { source: "records" },
	name: { key: "test.records", namespace: "provider-plugin" },
};

const optionsSchema = {
	unknownKeys: "strict",
	fields: {
		passRawQuery: {
			type: "boolean",
			label: "Pass raw query",
			description: "Pass the raw query to the provider",
		},
	},
} satisfies PropertySchema;

const dynamicOptionsSchema = {
	unknownKeys: "strict",
	fields: {
		status: {
			type: "enum",
			label: "Status",
			description: "Status",
			choices: { kind: "dynamic", source: "statuses" },
		},
	},
} satisfies PropertySchema;

const searchScript = {
	providerId,
	source: "source",
	compiledFormat: 1,
	pluginId: "records",
	name: "Records search",
	slug: "records.search",
	createdAt: new Date(0),
	updatedAt: new Date(0),
	compiledCode: "compiled",
	contentHash: "records-search-hash",
	pluginRevisionId: "records-revision",
	id: SandboxScriptId.make("search-script-id"),
	metadata: {
		...emptySandboxExecutionMetadata,
		name: "records.provider",
		slug: "records.provider",
		kind: "provider" as const,
		providerOperations: ["details", "search", "search-options"] as const,
	},
};

const searchOptionsScript = { ...searchScript, optionsSchema: null };

type Execute = (call: ScriptCall) => Effect.Effect<SandboxExecutionResult>;

const runsSearchOptions = (input: ScriptCall) =>
	Predicate.hasProperty(input.input, "operation") && input.input.operation === "search-options";

class FakeProviderSearch extends Context.Service<
	FakeProviderSearch,
	{ readonly executions: Effect.Effect<ReadonlyArray<ScriptCall>> }
>()("@ryot-io/kernel-backend/modules/entities/providers/search-service.test/FakeProviderSearch") {}

const defaultExecute: Execute = (run) =>
	Effect.succeed({
		logs: [],
		error: null,
		status: "completed" as const,
		value: { items: [{ title: "Record", externalId: `${run.principal.scriptId}-external` }] },
	});

const makeLayer = (input?: {
	readonly execute?: Execute;
	readonly hidden?: ReadonlyArray<string>;

	readonly optionsSchema?: null | PropertySchema;
	readonly optionsScript?: typeof searchOptionsScript;
	readonly searchError?: "inactive_provider" | "unsupported_operation";
	readonly searchOptionsError?:
		"inactive_provider" | "script_unavailable" | "unsupported_operation";
}) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const executions = yield* Ref.make<ReadonlyArray<ScriptCall>>([]);
			return Layer.mergeAll(
				Layer.mock(ContentReportsRepository)({
					hiddenExternalIds: () => Effect.succeed(new Set(input?.hidden)),
				}),
				makePluginRuntimeResolverTestLayer({
					resolveUserSearchScript: () =>
						input?.searchError
							? Effect.fail(
									new UnsupportedProviderOperationError({
										providerId,
										operation: "search",
										reason: input.searchError,
										providerSlug: provider.slug,
									}),
								)
							: Effect.succeed({
									...searchScript,
									provider,
									optionsSchema: input?.optionsSchema ?? null,
									searchOptions: input?.searchOptionsError
										? Effect.fail(
												new UnsupportedProviderOperationError({
													providerId,
													operation: "search-options",
													providerSlug: provider.slug,
													reason: input.searchOptionsError,
												}),
											)
										: Effect.succeed(input?.optionsScript ?? searchOptionsScript),
								}),
				}),
				makeSandboxRepositoryTestLayer({
					pinnedPrincipal: (scriptId, subject) =>
						Effect.succeed(makeUserPrincipal({ subject, scriptId })),
				}),
				scriptCallsLayer((run) =>
					Ref.update(executions, (all) => [...all, run]).pipe(
						Effect.andThen(() => (input?.execute ?? defaultExecute)(run)),
					),
				),
				Layer.succeed(FakeProviderSearch, { executions: Ref.get(executions) }),
			);
		}),
	);

const assertFailureInstance = <A, E>(
	exit: Exit.Exit<A, E>,
	error: typeof ProviderEntityNotFound | typeof ProviderEntityBadRequest,
) => {
	assert(Exit.isFailure(exit));
	const failure = Cause.findErrorOption(exit.cause);
	assert(Option.isSome(failure));
	expect(failure.value).toBeInstanceOf(error);
};

withLayer(() =>
	makeLayer({
		optionsSchema,
		hidden: ["hidden-external"],
		execute: () =>
			Effect.succeed({
				logs: [],
				error: null,
				status: "completed" as const,
				value: {
					items: [
						{ title: "Record", externalId: "search-script-id-external" },
						{ title: "Hidden", externalId: "hidden-external" },
					],
				},
			}),
	}),
).effect(
	"executes one provider search and returns its singular response without hidden items",
	() =>
		Effect.gen(function* () {
			const service = yield* makeProviderEntitySearchService;
			const result = yield* service.search(
				user,
				{ page: 2, providerId, pageSize: 10, query: "record", options: { passRawQuery: true } },
				false,
			);

			const executions = yield* (yield* FakeProviderSearch).executions;
			expect(result.items.map(({ externalId }) => externalId)).toEqual([
				"search-script-id-external",
			]);
			expect(executions).toHaveLength(1);
			expect(executions[0]?.principal.subject).toEqual({ type: "user", userId: user.id });
		}),
);

withLayer(() => makeLayer({ optionsSchema, execute: () => Effect.die("unused") })).effect(
	"returns static options without executing the auxiliary operation",
	() =>
		Effect.gen(function* () {
			const service = yield* makeProviderEntitySearchService;
			const schema = yield* service.resolveSearchOptionsSchema(user, providerId);
			expect(schema).toEqual(optionsSchema);
			expect((yield* (yield* FakeProviderSearch).executions).length).toBe(0);
		}),
);

withLayer(() =>
	makeLayer({
		execute: () => Effect.die("unused"),
		optionsSchema: {
			unknownKeys: "strict",
			fields: {
				status: {
					type: "enum",
					label: "Status",
					description: "Status",
					validation: { required: true },
					choices: { kind: "static", values: [{ value: "active" }] },
				},
			},
		} satisfies PropertySchema,
	}),
).effect("keeps required static options validation for omitted options", () =>
	Effect.gen(function* () {
		const service = yield* makeProviderEntitySearchService;
		const exit = yield* Effect.exit(
			service.search(user, { page: 1, providerId, pageSize: 20, query: "record" }, false),
		);
		assertFailureInstance(exit, ProviderEntityBadRequest);
	}),
);

withLayer(() =>
	makeLayer({
		optionsSchema: dynamicOptionsSchema,
		execute: () =>
			Effect.succeed({
				logs: [],
				error: null,
				status: "completed" as const,
				value: { sources: { statuses: [{ value: "active", label: "Active" }] } },
			}),
	}),
).effect("materializes dynamic search options and reuses the cached result", () =>
	Effect.gen(function* () {
		const service = yield* makeProviderEntitySearchService;
		const schema = yield* service.resolveSearchOptionsSchema(user, providerId);
		expect(schema).toMatchObject({
			fields: {
				status: { choices: { kind: "static", values: [{ value: "active", label: "Active" }] } },
			},
		});
		expect(yield* service.resolveSearchOptionsSchema(user, providerId)).toEqual(schema);
		const executions = yield* (yield* FakeProviderSearch).executions;
		expect(executions).toHaveLength(1);
	}),
);

withLayer(() =>
	makeLayer({
		optionsSchema: dynamicOptionsSchema,
		searchOptionsError: "unsupported_operation",
		execute: () =>
			Effect.succeed({ logs: [], error: null, value: { items: [] }, status: "completed" as const }),
	}),
).effect("keeps plain dynamic searches available when options resolution fails", () =>
	Effect.gen(function* () {
		const service = yield* makeProviderEntitySearchService;
		yield* service.search(user, { page: 1, providerId, pageSize: 20, query: "record" }, false);
		const executions = yield* (yield* FakeProviderSearch).executions;
		expect(executions).toHaveLength(1);
		expect(executions[0]).toMatchObject({
			principal: { scriptId: searchScript.id },
			input: { operation: "search", input: { query: "record" } },
		});
		expect(executions[0]?.input).not.toHaveProperty("input.options");
	}),
);

withLayer(() =>
	makeLayer({ optionsSchema: dynamicOptionsSchema, searchOptionsError: "script_unavailable" }),
).effect("rejects filtered dynamic searches when options resolution fails", () =>
	Effect.gen(function* () {
		const service = yield* makeProviderEntitySearchService;
		const exit = yield* Effect.exit(
			service.search(
				user,
				{ page: 1, providerId, pageSize: 20, query: "record", options: { status: "active" } },
				false,
			),
		);
		assertFailureInstance(exit, ProviderEntityBadRequest);
	}),
);

const dynamicOptionsExecute: Execute = (input) =>
	Effect.succeed({
		logs: [],
		error: null,
		status: "completed" as const,
		value: runsSearchOptions(input)
			? { sources: { statuses: [{ value: "active" }] } }
			: { items: [] },
	});

withLayer(() =>
	makeLayer({ execute: dynamicOptionsExecute, optionsSchema: dynamicOptionsSchema }),
).effect("validates dynamic option membership before provider search execution", () =>
	Effect.gen(function* () {
		const service = yield* makeProviderEntitySearchService;
		const exit = yield* Effect.exit(
			service.search(
				user,
				{ page: 1, providerId, pageSize: 20, query: "record", options: { status: "unknown" } },
				false,
			),
		);
		assertFailureInstance(exit, ProviderEntityBadRequest);
		const executions = yield* (yield* FakeProviderSearch).executions;
		expect(executions).toHaveLength(1);
		expect(executions[0]?.input).toMatchObject({ operation: "search-options" });
	}),
);

withLayer(() => makeLayer({ searchError: "inactive_provider" })).effect(
	"rejects a missing provider",
	() =>
		Effect.gen(function* () {
			const service = yield* makeProviderEntitySearchService;
			const exit = yield* Effect.exit(
				service.search(user, { page: 1, providerId, pageSize: 20, query: "record" }, false),
			);
			assertFailureInstance(exit, ProviderEntityNotFound);
		}),
);

withLayer(() =>
	makeLayer({
		execute: () =>
			Effect.succeed({
				logs: [],
				error: null,
				value: { items: [{}] },
				status: "completed" as const,
			}),
	}),
).effect("fails the whole request when provider output cannot be decoded", () =>
	Effect.gen(function* () {
		const service = yield* makeProviderEntitySearchService;
		const exit = yield* Effect.exit(
			service.search(user, { page: 1, providerId, pageSize: 20, query: "record" }, false),
		);
		assertFailureInstance(exit, ProviderEntityBadRequest);
	}),
);
