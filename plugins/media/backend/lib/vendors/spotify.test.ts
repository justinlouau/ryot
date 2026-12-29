import { describe, expect } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import { spotifyPage } from "./spotify";

describe("Spotify inventory pages", () => {
	it.effect.each([
		{ total: -1, items: [] },
		{ total: 3, offset: 0, items: [{ id: "t1" }] },
		{
			total: 3,
			offset: 1,
			items: [{ id: "t1" }],
			next: "https://api.spotify.com/v1/albums/a/tracks?offset=1",
		},
		{ total: 3, offset: 1, next: "not a URL", items: [{ id: "t1" }] },
		{
			total: 3,
			offset: 1,
			items: [{ id: "t1" }],
			next: "https://elsewhere.example/tracks?offset=2",
		},
		{
			total: 2,
			offset: 1,
			items: [{ id: "t1" }],
			next: "https://api.spotify.com/v1/albums/a/tracks?offset=2",
		},
	])("rejects inconsistent pagination metadata", (page) =>
		Effect.gen(function* () {
			const error = yield* spotifyPage(page, 1, null).pipe(Effect.flip);
			expect(error.message).toContain("Spotify");
		}),
	);

	it.effect("uses the returned count instead of the requested limit for the next offset", () =>
		Effect.gen(function* () {
			const page = yield* spotifyPage(
				{
					total: 5,
					offset: 1,
					items: [{ id: "t1" }, { id: "t2" }],
					next: "https://api.spotify.com/v1/albums/a/tracks?offset=3",
				},
				1,
				5,
			);
			expect(page.nextOffset).toBe(3);
			expect(page.total).toBe(5);
		}),
	);
});
