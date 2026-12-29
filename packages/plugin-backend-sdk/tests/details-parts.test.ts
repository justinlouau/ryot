import { describe, expect } from "bun:test";
import assert from "node:assert/strict";

import { SANDBOX_RESULT_MAX_BYTES } from "@ryot-io/contract/modules/scripts/wire";
import { providerDetailsPart } from "@ryot-io/plugin-backend-sdk/details-parts";
import type { ProviderDetailsChildEntity } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { it } from "@ryot-io/testing/effect-test";
import { jsonByteLength } from "@ryot-io/ts-utils/json";

const show = { name: "Show", properties: {} };

describe("provider details in parts", () => {
	const description = "é".repeat(100_000);
	const episode = (externalId: string) => ({
		externalId,
		name: externalId,
		properties: { description },
		entitySchemaSlug: "episode",
	});
	const film = (externalId: string) => ({
		...episode(externalId),
		properties: { description: "a".repeat(SANDBOX_RESULT_MAX_BYTES * 0.6) },
	});
	const season = (number: number, episodes: number): ProviderDetailsChildEntity => ({
		properties: {},
		name: `Season ${number}`,
		externalId: `s${number}`,
		entitySchemaSlug: "season",
		childEntities: Array.from({ length: episodes }, (_, index) => episode(`s${number}e${index}`)),
	});
	it.effect(
		"sends each child of a long list once, below its parent, in parts that fit a result",
		() =>
			Effect.gen(function* () {
				const children = [
					season(1, 3),
					season(2, 40),
					season(3, 0),
					film("f1"),
					film("f2"),
					season(4, 5),
				];
				const properties = { description: "a".repeat(SANDBOX_RESULT_MAX_BYTES * 0.3) };
				const details = (continuation?: unknown) =>
					providerDetailsPart(
						{ properties, name: "Show", childEntities: children },
						continuation,
						SANDBOX_RESULT_MAX_BYTES,
					);
				const sent: string[] = [];
				const parents = new Set<string>();
				let part = yield* details();
				for (;;) {
					expect(jsonByteLength(part)).toBeLessThan(SANDBOX_RESULT_MAX_BYTES);
					for (const { externalId, childEntities = [] } of part.childEntities ?? []) {
						parents.add(externalId);
						sent.push(...childEntities.map((child) => child.externalId));
					}
					if (part.childContinuation === undefined) {
						break;
					}
					part = yield* details(part.childContinuation);
				}
				expect([...parents]).toEqual(["s1", "s2", "s3", "f1", "f2", "s4"]);
				expect(sent).toEqual(
					children.flatMap(({ childEntities = [] }: ProviderDetailsChildEntity) =>
						childEntities.map(({ externalId }) => externalId),
					),
				);
			}),
	);

	it.effect.each([
		{ changed: undefined, name: "has no children any more" },
		{ name: "lost a child it already sent", changed: [season(1, 2), season(2, 40)] },
		{ changed: [season(2, 40), season(1, 3)], name: "lists its children in another order" },
	])("fails when the title $name since the last part", ({ changed }) =>
		Effect.gen(function* () {
			const { childContinuation } = yield* providerDetailsPart(
				{ ...show, childEntities: [season(1, 3), season(2, 40)] },
				undefined,
				SANDBOX_RESULT_MAX_BYTES,
			);
			assert(childContinuation !== undefined);
			const error = yield* Effect.flip(
				providerDetailsPart(
					{ ...show, ...(changed ? { childEntities: changed } : {}) },
					childContinuation,
					SANDBOX_RESULT_MAX_BYTES,
				),
			);
			expect(error).toMatchObject({ _tag: "ProviderChildrenChangedError" });
		}),
	);

	it.effect("fails when a child does not fit a part together with its parents", () =>
		Effect.gen(function* () {
			const half = "a".repeat(SANDBOX_RESULT_MAX_BYTES / 2);
			const properties = { description: half };
			const details = {
				...show,
				childEntities: [
					{ ...season(1, 0), properties, childEntities: [{ ...episode("s1e1"), properties }] },
				],
			};
			const { childContinuation } = yield* providerDetailsPart(
				details,
				undefined,
				SANDBOX_RESULT_MAX_BYTES,
			);
			const error = yield* Effect.flip(
				providerDetailsPart(details, childContinuation, SANDBOX_RESULT_MAX_BYTES),
			);
			expect(error).toMatchObject({ _tag: "ProviderDetailsTooLargeError" });
			expect(error.message).toContain("s1e1");
		}),
	);
});
