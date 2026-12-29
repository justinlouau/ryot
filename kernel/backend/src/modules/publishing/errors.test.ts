import { expect } from "bun:test";

import { SharingError } from "@ryot-io/contract/modules/publishing/schemas";
import { it } from "@ryot-io/testing/effect-test";
import { Cause, Effect, Logger } from "effect";

import { failAsSharingError, sharingError } from "./errors";

it.effect("tells the administrator why a page failed and its reader only that it did", () =>
	Effect.gen(function* () {
		const causes: unknown[] = [];
		const logger = Logger.make<unknown, void>(({ cause }) => void causes.push(Cause.squash(cause)));
		const read = <A>(effect: Effect.Effect<A, unknown>) =>
			Effect.flip(failAsSharingError(effect)).pipe(
				Effect.provideService(Logger.CurrentLoggers, new Set([logger])),
			);

		const reason = new Error("statement timeout");
		expect(yield* read(Effect.fail(reason))).toEqual(sharingError("unavailable"));
		expect(causes).toEqual([reason]);

		const limit = yield* read(Effect.fail(sharingError("limit")));
		expect(limit).toBeInstanceOf(SharingError);
		expect(limit.code).toBe("limit");
		expect(causes).toHaveLength(1);
	}),
);
