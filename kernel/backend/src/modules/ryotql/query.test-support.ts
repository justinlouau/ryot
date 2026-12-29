import type { NamedQuery } from "@ryot-io/contract/modules/ryotql/authored";
import { assert } from "@ryot-io/testing/assert";
import { Effect } from "effect";

import { RyotQLService } from "./service";

export const executeQueryItems = Effect.fn(function* (query: NamedQuery) {
	const service = yield* RyotQLService;
	const response = yield* service.executeForUser(
		"owner",
		null,
		"plugin",
		{ source: { kind: "inline", document: { queries: { query } } } },
		"internal",
	);
	const result = response.data["query"];
	assert(result);
	return result.items;
});
