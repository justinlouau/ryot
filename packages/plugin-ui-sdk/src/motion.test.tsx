import { describe, expect } from "bun:test";

import { it } from "@ryot-io/testing/effect-test";
import { screen, waitFor } from "@testing-library/react";
import { Effect } from "effect";

import { render } from "./i18n.test-support";
import { Collapse } from "./motion";

describe("shared motion lifecycle", () => {
	it.live("makes collapsed controls inaccessible while their exit finishes", () =>
		Effect.gen(function* () {
			const view = render(
				<Collapse open>
					<button>Options</button>
				</Collapse>,
			);
			view.rerender(
				<Collapse open={false}>
					<button>Options</button>
				</Collapse>,
			);
			expect(screen.queryByRole("button", { name: "Options" })).toBeNull();
			yield* Effect.promise(() => waitFor(() => expect(screen.queryByText("Options")).toBeNull()));
		}),
	);
});
