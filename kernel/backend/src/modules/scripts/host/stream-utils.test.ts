import { describe, expect } from "bun:test";

import { it } from "@ryot-io/testing/effect-test";
import { Effect, Stream } from "effect";

import { readSandboxByteLimitedText } from "./stream-utils";

describe("sandbox byte-limited text streams", () => {
	it.effect("assembles chunks and decodes UTF-8 text", () =>
		Effect.gen(function* () {
			const body = yield* readSandboxByteLimitedText(
				Stream.fromIterable([new Uint8Array([0xf0, 0x9f]), new Uint8Array([0x99, 0x82])]),
				4,
				"oversized",
			);

			expect(body).toBe("🙂");
		}),
	);
});
