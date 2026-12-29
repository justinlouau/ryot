import { describe, expect } from "bun:test";

import { AuthRateLimited, DemoOperationProtected } from "@ryot-io/contract/auth-middleware";
import type { ContractPayload, ContractRequest, ContractSuccess } from "@ryot-io/contract/client";
import { ReadOnlyFrame } from "@ryot-io/contract/modules/pages/read-only-frame";
import {
	PluginConflictError,
	PluginInvocationError,
	PluginNotFoundError,
	PluginOperationRejected,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { EntityId, EventId, PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { withLayer } from "@ryot-io/testing/effect-test";
import { Context, Effect, Layer, Ref, Schema } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import type { ApiScope } from "#/api/scope";
import { demoProtectionMessage } from "#/modules/demo-protection";
import { PluginOperationsService } from "#/modules/pages/bridge/operations";

const rejection = { namespace: "fixture", key: "operation.rejected" };

const scope: ApiScope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };

type InvokeResult = Effect.Effect<ContractSuccess<"plugins", "invoke">, AuthenticatedApiError>;

type InvokeRequest = {
	readonly payload: ContractPayload<"plugins", "invoke">;
	readonly params: ContractRequest<"plugins", "invoke">["params"];
};

class FakePluginsApi extends Context.Service<
	FakePluginsApi,
	{ readonly requests: Effect.Effect<ReadonlyArray<InvokeRequest>> }
>()("@ryot-io/kernel-client/modules/pages/bridge/operations.test/FakePluginsApi") {}

const operationsLayer = (reply: () => InvokeResult) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const requests = yield* Ref.make<ReadonlyArray<InvokeRequest>>([]);
			return Layer.merge(
				Layer.provide(
					PluginOperationsService.layer,
					makeAuthenticatedApiStub({
						plugins: {
							invoke: (_scope, request) =>
								Ref.update(requests, (all) => [...all, request]).pipe(Effect.andThen(reply())),
						},
					}),
				),
				Layer.succeed(FakePluginsApi, { requests: Ref.get(requests) }),
			);
		}),
	);

const failing = (cause: unknown) =>
	operationsLayer(() => Effect.fail(new AuthenticatedApiError({ cause })));

describe("plugin operations service", () => {
	withLayer(
		operationsLayer(() => Effect.succeed({ result: "ignored", committed: { events: [] } })),
	).effect("invokes the explicitly targeted plugin and operation at the recorded revision", () =>
		Effect.gen(function* () {
			const service = yield* PluginOperationsService;
			yield* service.invoke({
				scope,
				contentHash: "source-hash",
				request: {
					operationSlug: "greet",
					input: { greeting: "hi" },
					packageId: PluginPackageId.make("test/fixture"),
				},
			});

			expect(yield* (yield* FakePluginsApi).requests).toEqual([
				{
					payload: { contentHash: "source-hash", payload: { greeting: "hi" } },
					params: { name: "fixture", publisher: "test", operationSlug: "greet" },
				},
			]);
		}),
	);

	const committed = {
		entityId: EntityId.make("entity-1"),
		events: [{ itemIdentity: "item-1", kind: "create" as const, eventId: EventId.make("event-1") }],
	};

	withLayer(operationsLayer(() => Effect.succeed({ committed, result: { greeted: "hi" } }))).effect(
		"maps a successful response to a success outcome",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginOperationsService;
				const outcome = yield* service.invoke({
					scope,
					contentHash: "source-hash",
					request: {
						input: null,
						operationSlug: "greet",
						packageId: PluginPackageId.make("test/fixture"),
					},
				});

				expect(outcome).toEqual({
					outcome: "success",
					value: { committed, value: { greeted: "hi" } },
				});
			}),
	);

	withLayer(
		failing(
			new PluginConflictError({
				reason: { code: "source-revision-stale", pluginId: PluginId.make("fixture") },
			}),
		),
	).effect("returns a kernel-only stale session result for a changed source revision", () =>
		Effect.gen(function* () {
			const service = yield* PluginOperationsService;
			const outcome = yield* service.invoke({
				scope,
				contentHash: "source-hash",
				request: {
					input: null,
					operationSlug: "greet",
					packageId: PluginPackageId.make("test/fixture"),
				},
			});

			expect(outcome).toEqual({ outcome: "stale-session" });
		}),
	);

	withLayer(
		failing(
			new PluginConflictError({ reason: { code: "changes-conflict", conflict: "entity-stale" } }),
		),
	).effect("classifies a stale change baseline as a changes-conflict failure", () =>
		Effect.gen(function* () {
			const service = yield* PluginOperationsService;
			const outcome = yield* service.invoke({
				scope,
				contentHash: "source-hash",
				request: {
					input: null,
					operationSlug: "greet",
					packageId: PluginPackageId.make("test/fixture"),
				},
			});

			expect(outcome).toEqual({
				outcome: "failure",
				conflict: "entity-stale",
				reason: "changes-conflict",
			});
		}),
	);

	const declaredFailures = [
		new AuthUnauthorized({ reason: { code: "authentication-required" } }),
		new AuthRateLimited({ reason: { retryAfterMs: null, code: "api-key-rate-limited" } }),
		new PluginNotFoundError({
			reason: { code: "plugin-not-found", pluginId: PluginId.make("fixture") },
		}),
		new PluginRequestError({ reason: { code: "upload-unavailable" } }),
		new PluginInvocationError({ reason: { diagnostics: [], code: "runtime-failed" } }),
		new PluginConflictError({
			reason: { code: "already-installed", packageId: PluginPackageId.make("test/client") },
		}),
	];

	for (const cause of declaredFailures) {
		withLayer(failing(cause)).effect(
			`classifies ${cause._tag} as a declared platform operation failure`,
			() =>
				Effect.gen(function* () {
					const service = yield* PluginOperationsService;
					const outcome = yield* service.invoke({
						scope,
						contentHash: "source-hash",
						request: {
							input: null,
							operationSlug: "greet",
							packageId: PluginPackageId.make("test/fixture"),
						},
					});

					expect(outcome).toEqual({ outcome: "failure", reason: "operation-failed" });
				}),
		);
	}

	const rejections = [
		{ message: rejection, cause: new PluginOperationRejected({ reason: rejection }) },
		{
			message: demoProtectionMessage,
			cause: new DemoOperationProtected({ reason: { code: "demo-operation-protected" } }),
		},
	];

	for (const { cause, message } of rejections) {
		withLayer(failing(cause)).effect(
			`carries the ${cause._tag} message as an operation-rejected failure`,
			() =>
				Effect.gen(function* () {
					const service = yield* PluginOperationsService;
					const outcome = yield* service.invoke({
						scope,
						contentHash: "source-hash",
						request: {
							input: null,
							operationSlug: "greet",
							packageId: PluginPackageId.make("test/fixture"),
						},
					});

					expect(outcome).toEqual({ message, outcome: "failure", reason: "operation-rejected" });
				}),
		);
	}

	withLayer(failing(new TypeError("network down"))).effect(
		"classifies an unrelated cause as a transport failure without leaking it",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginOperationsService;
				const outcome = yield* service.invoke({
					scope,
					contentHash: "source-hash",
					request: {
						input: null,
						operationSlug: "greet",
						packageId: PluginPackageId.make("test/fixture"),
					},
				});

				expect(outcome).toEqual({ outcome: "failure", reason: "transport" });
				expect(outcome).not.toHaveProperty("cause");
				expect(
					yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(outcome),
				).not.toContain("network down");
			}),
	);
});

withLayer(failing(new ReadOnlyFrame({ reason: { code: "read-only-frame" } }))).effect(
	"preserves a read-only frame refusal for display",
	() =>
		Effect.gen(function* () {
			const service = yield* PluginOperationsService;
			expect(
				yield* service.invoke({
					contentHash: "hash",
					scope: { ...scope, readOnlyFrame: true },
					request: {
						input: null,
						operationSlug: "write",
						packageId: PluginPackageId.make("test/fixture"),
					},
				}),
			).toEqual({ outcome: "failure", reason: "read-only-frame" });
			expect(yield* (yield* FakePluginsApi).requests).toEqual([
				{
					payload: { payload: null, contentHash: "hash" },
					params: { name: "fixture", publisher: "test", operationSlug: "write" },
				},
			]);
		}),
);
