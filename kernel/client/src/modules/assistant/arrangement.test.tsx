import { expect } from "bun:test";

import { AssistantError } from "@ryot-io/contract/modules/assistant/schemas";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { it } from "@ryot-io/testing/effect-test";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";

import { approvalCall, conversationId, mountApproval, turnId } from "./approval.test-support";

const arrangementCall = (args: JsonValue) =>
	approvalCall(
		"application.apply",
		"Arrange destinations",
		"Changes the arranged destinations.",
		args,
	);

it.live("confirms an arrangement by what it adds, removes, and leaves in order", () =>
	Effect.gen(function* () {
		const record = arrangementCall({
			proposal: {
				revision: 7,
				added: ["Notes"],
				removed: ["Tasks"],
				keys: ["notes-destination"],
				after: ["Journal", "Notes"],
				before: ["Journal", "Tasks"],
			},
		});
		const { view, decisions } = mountApproval(record);
		try {
			const card = yield* Effect.promise(() =>
				screen.findByRole("region", { name: "Approve Arrange destinations" }),
			);
			const adds = within(card).getByText("Adds").nextElementSibling;
			const removes = within(card).getByText("Removes").nextElementSibling;
			expect(adds?.textContent).toBe("Notes");
			expect(removes?.textContent).toBe("Tasks");
			expect(within(card).queryByText("Rearranged")).toBeNull();
			const after = within(card).getByRole("region", { name: "After this change" });
			expect(
				within(after)
					.getAllByRole("listitem")
					.map((item) => item.textContent),
			).toEqual(["1Journal", "2Notes Added"]);
			expect(within(card).queryByText(/Changes the arranged destinations/)).toBeNull();
			expect(within(card).queryByText(/notes-destination|revision/)).toBeNull();
			expect(within(card).queryByRole("button", { name: "Show raw input" })).toBeNull();
			fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
			yield* Effect.promise(() =>
				waitFor(() =>
					expect(decisions).toEqual([
						{
							turnId,
							conversationId,
							decision: "approve",
							expectedRevision: 2,
							toolCallId: record.id,
						},
					]),
				),
			);
		} finally {
			yield* Effect.promise(view.dispose);
		}
	}),
);

it.live("offers only declining when an arrangement proposal can't be read", () =>
	Effect.gen(function* () {
		const record = arrangementCall({ proposal: { after: "Journal", before: ["Journal"] } });
		const { view, decisions } = mountApproval(record);
		try {
			const card = yield* Effect.promise(() =>
				screen.findByRole("region", { name: "Approve Arrange destinations" }),
			);
			expect(within(card).getByRole("status").textContent).toBe(
				"Couldn't read this change. Decline it and ask Ryo again.",
			);
			expect(within(card).queryByText("After this change")).toBeNull();
			expect(within(card).queryByRole("button", { name: "Approve" })).toBeNull();
			expect(within(card).queryByRole("button", { name: "Revise" })).toBeNull();
			expect(within(card).queryByRole("button", { name: "Show raw input" })).toBeNull();
			fireEvent.click(within(card).getByRole("button", { name: "Decline" }));
			yield* Effect.promise(() =>
				waitFor(() => expect(decisions.map(({ decision }) => decision)).toEqual(["decline"])),
			);
		} finally {
			yield* Effect.promise(view.dispose);
		}
	}),
);

it.live("sends written feedback as a declined revision and keeps it after a conflict", () =>
	Effect.gen(function* () {
		const record = arrangementCall({
			proposal: { before: [], removed: [], added: ["Notes"], after: ["Notes"] },
		});
		const { view, decisions } = mountApproval(
			record,
			new AuthenticatedApiError({
				cause: new AssistantError({ reason: { code: "decision-conflict" } }),
			}),
		);
		try {
			const card = yield* Effect.promise(() =>
				screen.findByRole("region", { name: "Approve Arrange destinations" }),
			);
			fireEvent.click(within(card).getByRole("button", { name: "Revise" }));
			const feedback = within(card).getByRole("textbox", { name: "What should Ryo change?" });
			expect(document.activeElement).toBe(feedback);
			expect(feedback.getAttribute("maxlength")).toBe("2000");
			expect(within(card).queryByRole("button", { name: "Approve" })).toBeNull();
			expect(within(card).queryByRole("button", { name: "Decline" })).toBeNull();
			fireEvent.change(feedback, { target: { value: "   " } });
			expect(within(card).getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(
				true,
			);
			fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));
			expect(within(card).queryByRole("textbox")).toBeNull();
			expect(document.activeElement).toBe(within(card).getByRole("button", { name: "Revise" }));
			fireEvent.click(within(card).getByRole("button", { name: "Revise" }));
			const reopened = within(card).getByRole("textbox", { name: "What should Ryo change?" });
			expect(reopened).toHaveProperty("value", "");
			fireEvent.change(reopened, { target: { value: "  Keep Notes last  " } });
			fireEvent.click(within(card).getByRole("button", { name: "Send" }));
			yield* Effect.promise(() => within(card).findByText(/Refresh the conversation/));
			expect(decisions).toEqual([
				{
					turnId,
					conversationId,
					decision: "decline",
					expectedRevision: 2,
					toolCallId: record.id,
					revisionRequest: "Keep Notes last",
				},
			]);
			expect(reopened).toHaveProperty("value", "  Keep Notes last  ");
		} finally {
			yield* Effect.promise(view.dispose);
		}
	}),
);
