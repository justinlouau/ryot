import { expect } from "bun:test";

import { it } from "@ryot-io/testing/effect-test";

import { mediaGenreGroups } from "./media-genres";

it("deduplicates genre aliases into shared provider identities", () => {
	expect(mediaGenreGroups("movie", ["SCI-FI", "Science Fiction", "Drama", " "])).toEqual([
		{
			direction: "outgoing",
			synchronization: "authoritative",
			coverage: { status: "complete" },
			relationshipSchemaSlug: "movie-to-genre",
			entities: [
				{
					name: "Science Fiction",
					externalId: "science fiction",
					providerSlug: "genre.media-catalog",
				},
				{ name: "Drama", externalId: "drama", providerSlug: "genre.media-catalog" },
			],
		},
	]);
});
