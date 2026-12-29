import { expect } from "bun:test";

import { entitlementRequired } from "@ryot-io/contract/schema/entitlement";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { layer, withLayer } from "@ryot-io/testing/effect-test";
import { Context, Duration, Effect, Layer, Option, Redacted, Ref } from "effect";
import type { HttpClientRequest } from "effect/http";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import { makeAppConfigLayer } from "#testing/effect";

import { EntitlementService } from "./entitlements";

const verificationResponse = (data: { valid: boolean; expiry?: string }) =>
	Promise.resolve(Response.json(data));

class FakeVerifier extends Context.Service<
	FakeVerifier,
	{ readonly requests: Effect.Effect<ReadonlyArray<HttpClientRequest.HttpClientRequest>> }
>()("@ryot-io/kernel-backend/platform/entitlements.test/FakeVerifier") {}

const fakeVerifierLayer = (
	respond: () => Promise<Response>,
	proKey: Option.Option<Redacted.Redacted> = Option.some(Redacted.make("pro-key-value")),
) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const requests = yield* Ref.make<ReadonlyArray<HttpClientRequest.HttpClientRequest>>([]);
			const client = HttpClient.make((request) =>
				Effect.gen(function* () {
					yield* Ref.update(requests, (all) => [...all, request]);
					const response = yield* Effect.tryPromise({
						try: respond,
						catch: (cause) =>
							new HttpClientError.HttpClientError({
								reason: new HttpClientError.TransportError({ cause, request }),
							}),
					});
					return HttpClientResponse.fromWeb(request, response);
				}),
			);
			return Layer.merge(
				Layer.succeed(FakeVerifier, { requests: Ref.get(requests) }),
				Layer.effect(EntitlementService, EntitlementService.make).pipe(
					Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
					Layer.provide(makeAppConfigLayer({ server: { proKey } })),
				),
			);
		}),
	);

withLayer(() =>
	fakeVerifierLayer(() => verificationResponse({ valid: true }), Option.none()),
).effect("makes no request when the Pro Key is empty", () =>
	Effect.gen(function* () {
		const entitlements = yield* EntitlementService;
		expect(yield* entitlements.has("pro")).toBe(false);
		expect(yield* (yield* FakeVerifier).requests).toHaveLength(0);
	}),
);

const harness = withLayer(() => fakeVerifierLayer(() => verificationResponse({ valid: true })));

harness.effect("returns true for a valid key", () =>
	Effect.gen(function* () {
		const entitlements = yield* EntitlementService;
		expect(yield* entitlements.has("pro")).toBe(true);
		const requests = yield* (yield* FakeVerifier).requests;
		expect(requests.map((request) => request.method)).toEqual(["POST"]);
		expect(requests.map((request) => request.headers["authorization"])).toEqual([
			"Bearer pro-key-value",
		]);
	}),
);

layer(fakeVerifierLayer(() => verificationResponse({ valid: false })))((test) => {
	test.effect("returns false when the key is no longer valid", () =>
		Effect.gen(function* () {
			const entitlements = yield* EntitlementService;
			expect(yield* entitlements.has("pro")).toBe(false);
			expect(yield* entitlements.current).toEqual([]);
		}),
	);

	test.effect("requires only declared entitlements", () =>
		Effect.gen(function* () {
			const entitlements = yield* EntitlementService;
			yield* entitlements.require(undefined);
			assertExitFails(yield* Effect.exit(entitlements.require("pro")), entitlementRequired("pro"));
		}),
	);
});

withLayer(() =>
	fakeVerifierLayer(() => verificationResponse({ valid: true, expiry: "whenever" })),
).effect("returns false when expiry is not a date", () =>
	Effect.gen(function* () {
		const entitlements = yield* EntitlementService;
		expect(yield* entitlements.has("pro")).toBe(false);
	}),
);

const recoveringVerifierLayer = Layer.unwrap(
	Effect.sync(() => {
		let attempts = 0;
		return fakeVerifierLayer(() => {
			attempts += 1;
			return attempts === 1
				? Promise.reject(new Error("connection refused"))
				: verificationResponse({ valid: true });
		});
	}),
);

withLayer(recoveringVerifierLayer).effect(
	"withholds Pro when the verifier is unreachable and asks again a minute later",
	() =>
		Effect.gen(function* () {
			const entitlements = yield* EntitlementService;
			const { requests } = yield* FakeVerifier;
			expect(yield* entitlements.has("pro")).toBe(false);
			yield* TestClock.adjust(Duration.seconds(59));
			expect(yield* entitlements.has("pro")).toBe(false);
			expect(yield* requests).toHaveLength(1);
			yield* TestClock.adjust(Duration.seconds(1));
			expect(yield* entitlements.has("pro")).toBe(true);
			expect(yield* requests).toHaveLength(2);
		}),
);

harness.effect("caches verification so two calls issue exactly one request", () =>
	Effect.gen(function* () {
		const entitlements = yield* EntitlementService;
		expect(yield* entitlements.has("pro")).toBe(true);
		expect(yield* entitlements.has("pro")).toBe(true);
		expect(yield* (yield* FakeVerifier).requests).toHaveLength(1);
	}),
);

withLayer(() =>
	fakeVerifierLayer(() => verificationResponse({ valid: true, expiry: "1970-01-01T00:30:00Z" })),
).effect("re-compares an unchanged expiry against the clock once the cache lapses", () =>
	Effect.gen(function* () {
		const entitlements = yield* EntitlementService;
		expect(yield* entitlements.has("pro")).toBe(true);
		yield* TestClock.adjust(Duration.hours(1));
		expect(yield* entitlements.has("pro")).toBe(false);
		expect(yield* (yield* FakeVerifier).requests).toHaveLength(2);
	}),
);
