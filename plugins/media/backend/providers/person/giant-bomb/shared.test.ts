import { describe, expect } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";

import {
	completeAdditiveGroup,
	httpSuccess,
	makeProviderTestHost,
	providerConfig,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";
import { details } from "./shared";

const makeHost = makeProviderTestHost(provider.manifest, {
	getPluginConfig: providerConfig("api-key"),
});

describe("person.giant-bomb sandbox script", () => {
	it.effect("maps games and franchises to outgoing additive relationships", () =>
		Effect.gen(function* () {
			const host = makeHost(() =>
				httpSuccess({
					error: "OK",
					results: {
						name: "Jane Dev",
						games: [
							{ name: "Game A", api_detail_url: "https://www.giantbomb.com/api/game/3030-9/" },
						],
						franchises: [
							{ name: "Zelda", api_detail_url: "https://www.giantbomb.com/api/franchise/3025-1/" },
						],
					},
				}),
			);

			const result = yield* runProviderTest("details", details, { externalId: "4010-1" }, host);
			expect(result.relatedEntityGroups).toMatchObject([
				{
					...completeAdditiveGroup,
					relationshipSchemaSlug: "person-to-video-game",
					entities: [{ externalId: "3030-9", providerSlug: "video-game.giant-bomb" }],
				},
				{
					...completeAdditiveGroup,
					relationshipSchemaSlug: "person-to-video-game-group",
					entities: [{ externalId: "3025-1", providerSlug: "video-game-group.giant-bomb" }],
				},
			]);
		}),
	);
});
