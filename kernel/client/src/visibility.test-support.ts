import { act } from "@testing-library/react";
import { Effect } from "effect";

export const documentVisibility = Effect.acquireRelease(
	Effect.sync(() => Object.getOwnPropertyDescriptor(document, "visibilityState")),
	(original) =>
		Effect.sync(() => {
			if (original) {
				Object.defineProperty(document, "visibilityState", original);
			} else {
				Reflect.deleteProperty(document, "visibilityState");
			}
		}),
).pipe(
	Effect.as((value: DocumentVisibilityState) =>
		act(() => {
			Object.defineProperty(document, "visibilityState", { value, configurable: true });
			document.dispatchEvent(new Event("visibilitychange"));
		}),
	),
);
