import { describe, expect } from "bun:test";

import type { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { it } from "@ryot-io/testing/effect-test";
import { waitFor } from "@testing-library/dom";
import { Effect } from "effect";
import { act, type ReactNode } from "react";

import type { RyotClientAdapter } from "../client/adapter";
import { RyotClientError } from "../client/errors";
import { RyotProvider } from "../queries/provider";
import { setupReactTests } from "../react.test-support";
import { ManagedAssetProvider, useManagedAssetUrl } from "./provider";

const { makeRoot, makeClock } = setupReactTests();

const makeLocators = (count: number): readonly ManagedAssetLocator[] =>
	Array.from({ length: count }, (_, index) => ({ type: "s3", key: `asset-${index}` }));

const render = (adapter: Partial<RyotClientAdapter>, children: ReactNode) => {
	const clock = makeClock(adapter);
	const { root, container } = makeRoot();
	act(() => root.render(<RyotProvider runtime={clock.runtime}>{children}</RyotProvider>));
	return {
		clock,
		container,
		rerender: (next: ReactNode) =>
			act(() => root.render(<RyotProvider runtime={clock.runtime}>{next}</RyotProvider>)),
	};
};

const successfulAdapter = (
	calls: (readonly ManagedAssetLocator[])[],
	expiresAt = "2026-09-04T13:00:00.000Z",
): Partial<RyotClientAdapter> => ({
	resolveAssets: (assets) => {
		calls.push(assets);
		return Effect.succeed(
			assets.map((asset) => ({
				asset,
				expiresAt,
				url: `https://cdn.test/${asset.type}-${asset.key}`,
			})),
		);
	},
});

describe("ManagedAssetProvider", () => {
	it.live("issues one resolve query per batch and none for an empty provider", () =>
		Effect.gen(function* () {
			const calls: (readonly ManagedAssetLocator[])[] = [];
			render(
				successfulAdapter(calls),
				<>
					<ManagedAssetProvider assets={makeLocators(65)}>content</ManagedAssetProvider>
					<ManagedAssetProvider assets={[]}>empty</ManagedAssetProvider>
				</>,
			);

			yield* Effect.promise(() =>
				waitFor(() => expect(calls.map((batch) => batch.length)).toEqual([64, 1])),
			);
		}),
	);

	it.live("does not query again when locators are reordered or repeated", () =>
		Effect.gen(function* () {
			const calls: (readonly ManagedAssetLocator[])[] = [];
			const locators = makeLocators(3);
			const mounted = render(
				successfulAdapter(calls),
				<ManagedAssetProvider assets={locators}>content</ManagedAssetProvider>,
			);
			yield* Effect.promise(() => waitFor(() => expect(calls).toHaveLength(1)));

			mounted.rerender(
				<ManagedAssetProvider assets={[...locators.toReversed(), ...locators.slice(0, 1)]}>
					content
				</ManagedAssetProvider>,
			);
			yield* Effect.promise(() => mounted.clock.advance(0));

			expect(calls).toHaveLength(1);
		}),
	);

	it.live("refreshes one minute before the earliest expiry", () =>
		Effect.gen(function* () {
			const calls: (readonly ManagedAssetLocator[])[] = [];
			const clock = makeClock(successfulAdapter(calls, "2026-09-04T12:05:00.000Z"));
			yield* Effect.promise(() => clock.setTime(Date.parse("2026-09-04T12:00:00.000Z")));
			const { root } = makeRoot();
			act(() =>
				root.render(
					<RyotProvider runtime={clock.runtime}>
						<ManagedAssetProvider assets={makeLocators(1)}>content</ManagedAssetProvider>
					</RyotProvider>,
				),
			);
			yield* Effect.promise(() => waitFor(() => expect(calls).toHaveLength(1)));

			yield* Effect.promise(() => clock.advance(4 * 60_000 - 1));
			expect(calls).toHaveLength(1);
			yield* Effect.promise(() => clock.advance(1));
			yield* Effect.promise(() => waitFor(() => expect(calls).toHaveLength(2)));
		}),
	);

	it.live("retains the cached URL when an expiry refresh fails", () =>
		Effect.gen(function* () {
			const asset = { type: "s3", key: "cover" } as const;
			let calls = 0;
			const clock = makeClock({
				resolveAssets: (assets) => {
					calls++;
					if (calls > 1) {
						return Effect.fail(new RyotClientError({ reason: "transport" }));
					}
					return Effect.succeed(
						assets.map((requested) => ({
							asset: requested,
							url: "https://cdn.test/stable-cover",
							expiresAt: "2026-09-04T12:05:00.000Z",
						})),
					);
				},
			});
			yield* Effect.promise(() => clock.setTime(Date.parse("2026-09-04T12:00:00.000Z")));
			const Probe = () => <p>{useManagedAssetUrl(asset) ?? "placeholder"}</p>;
			const { root, container } = makeRoot();
			act(() =>
				root.render(
					<RyotProvider runtime={clock.runtime}>
						<ManagedAssetProvider assets={[asset]}>
							<Probe />
						</ManagedAssetProvider>
					</RyotProvider>,
				),
			);
			yield* Effect.promise(() =>
				waitFor(() => expect(container.textContent).toBe("https://cdn.test/stable-cover")),
			);

			yield* Effect.promise(() => clock.advance(4 * 60_000));
			yield* Effect.promise(() => waitFor(() => expect(calls).toBe(2)));
			expect(container.textContent).toBe("https://cdn.test/stable-cover");
		}),
	);
});
