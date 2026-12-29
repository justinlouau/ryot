import { expect } from "bun:test";

import { it } from "@ryot-io/testing/effect-test";
import { Deferred, Effect } from "effect";

import { postAnonymousJson } from "./anonymous-post";

it.live("sends no headers beyond those a cross-origin recipient allows", () =>
	Effect.gen(function* () {
		const received = yield* Deferred.make<Headers>();
		const completed = yield* Deferred.make<number | undefined>();
		const server = yield* Effect.acquireRelease(
			Effect.sync(() =>
				Bun.serve({
					port: 0,
					fetch: (request) => {
						Deferred.doneUnsafe(received, Effect.succeed(request.headers));
						return new Response(null, { status: 204 });
					},
				}),
			),
			(running) => Effect.promise(() => running.stop(true)),
		);

		postAnonymousJson(server.url.href, { page: "/" }, (status) => {
			Deferred.doneUnsafe(completed, Effect.succeed(status));
		});

		expect(yield* Deferred.await(completed)).toBe(204);
		const headers = yield* Deferred.await(received);
		expect(headers.get("content-type")).toBe("application/json");
		expect(headers.has("b3")).toBe(false);
		expect(headers.has("traceparent")).toBe(false);
	}),
);
