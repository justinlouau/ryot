import { expect } from "bun:test";

import { emptySandboxExecutionMetadata, fixtureManifest } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { it } from "@ryot-io/testing/effect-test";
import { Effect } from "effect";

import { calendarSourcePackage } from "#modules/calendar-sources/test-support";

import { validatePluginManifestReferences } from "./validation";

it.effect(
	"rejects a script slug that a provider operation's script uses and references to operation scripts",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const [automation] = manifest.scripts;
			const [hook] = manifest.hooks;
			assert(automation?.kind === "automation" && hook);
			const provider = {
				...emptySandboxExecutionMetadata,
				slug: "fixture",
				name: "Fixture",
				kind: "provider" as const,
				providerOperations: ["details" as const],
				entry: "backend/providers/fixture/provider.sandbox.ts",
			};
			expect(
				yield* Effect.flip(
					validatePluginManifestReferences({
						...manifest,
						scripts: [provider, automation, { ...automation, slug: "fixture.details" }],
					}),
				),
			).toMatchObject({ issues: ["Duplicate script slug: fixture.details"] });
			expect(
				yield* Effect.flip(
					validatePluginManifestReferences({
						...manifest,
						scripts: [provider, automation],
						hooks: [{ ...hook, scriptSlug: "fixture.details" }],
					}),
				),
			).toMatchObject({
				issues: ["Automation hook references missing definition: fixture.details"],
			});
		}),
);

it.effect("rejects duplicate and path-like calendar source slugs", () =>
	Effect.gen(function* () {
		const manifest = fixtureManifest();
		const [source] = calendarSourcePackage("fixture").manifest.calendarSources;
		assert(source);
		expect(
			yield* validatePluginManifestReferences({ ...manifest, calendarSources: [source] }),
		).toBeUndefined();
		expect(
			yield* Effect.flip(
				validatePluginManifestReferences({ ...manifest, calendarSources: [source, source] }),
			),
		).toMatchObject({ issues: ["Duplicate calendar source slug: dates"] });
		expect(
			yield* Effect.flip(
				validatePluginManifestReferences({
					...manifest,
					calendarSources: [{ ...source, slug: "nested/dates" }],
				}),
			),
		).toMatchObject({ issues: ["calendar source slug cannot contain '/': nested/dates"] });
	}),
);
