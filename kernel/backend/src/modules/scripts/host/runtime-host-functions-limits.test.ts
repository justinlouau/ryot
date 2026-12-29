import { describe, expect } from "bun:test";

import { SANDBOX_LIMITS } from "@ryot-io/sandbox/protocol/limits";
import { assert } from "@ryot-io/testing/assert";
import { it } from "@ryot-io/testing/effect-test";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { Effect } from "effect";
import { FetchHttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { applySandboxHttpRequestInit, readSandboxHttpResponseText } from "./runtime-host-functions";

const request = HttpClientRequest.get("https://example.com");
const fromWeb = (response: Response) => HttpClientResponse.fromWeb(request, response);

describe("sandbox HTTP response limits", () => {
	it.effect(
		"keeps TLS verification secure by default and disables it only for opted-in calls",
		() =>
			Effect.gen(function* () {
				const secureRequestInit: RequestInit = { redirect: "follow" };
				const readRequestInit = FetchHttpClient.RequestInit;
				const secure = yield* applySandboxHttpRequestInit(readRequestInit, undefined).pipe(
					Effect.provideService(FetchHttpClient.RequestInit, secureRequestInit),
				);
				const insecure = yield* applySandboxHttpRequestInit(readRequestInit, true).pipe(
					Effect.provideService(FetchHttpClient.RequestInit, secureRequestInit),
				);

				expect(secure).toBe(secureRequestInit);
				expect(insecure).toEqual<unknown>({ tls: { rejectUnauthorized: false } });
			}),
	);

	it.effect("accepts a multi-byte body at the streamed byte boundary", () =>
		Effect.gen(function* () {
			const multiByte = "🙂".repeat(SANDBOX_LIMITS.http.responseBytes / 4);
			const multiByteBody = yield* readSandboxHttpResponseText(fromWeb(new Response(multiByte)));
			expect(utf8ByteLength(multiByteBody)).toBe(SANDBOX_LIMITS.http.responseBytes);
		}),
	);

	it.effect("fails while streaming as soon as the response exceeds the limit", () =>
		Effect.gen(function* () {
			let cancelled = false;
			const body = new ReadableStream<Uint8Array>({
				cancel() {
					cancelled = true;
				},
				start(controller) {
					controller.enqueue(new Uint8Array(SANDBOX_LIMITS.http.responseBytes));
					controller.enqueue(new Uint8Array([1]));
				},
			});
			const exit = yield* Effect.exit(readSandboxHttpResponseText(fromWeb(new Response(body))));

			assert(exit._tag === "Failure");
			expect(String(exit.cause)).toContain(
				`httpCall response body exceeds ${SANDBOX_LIMITS.http.responseBytes} bytes`,
			);
			expect(cancelled).toBe(true);
		}),
	);
});
