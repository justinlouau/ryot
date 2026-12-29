import { expect } from "bun:test";

import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { it } from "@ryot-io/testing/effect-test";
import { Effect } from "effect";

import {
	collectEmbeddedEntityIds,
	DataReferenceError,
	rewriteManagedAssetLocators,
	rewritePropertyReferences,
} from "./references";

const schema = {
	fields: {
		links: {
			label: "Links",
			type: "array" as const,
			description: "Recorded event references",
			items: {
				label: "Event",
				type: "string" as const,
				description: "Source record",
				reference: { kind: "event-id" as const },
			},
		},
	},
};

const nestedReferenceSchema = {
	fields: {
		summary: { label: "Summary", type: "string" as const, description: "Ordinary text" },
		details: {
			label: "Details",
			type: "object" as const,
			description: "Nested values",
			properties: {
				summary: { label: "Summary", type: "string" as const, description: "Ordinary text" },
				eventReference: {
					type: "string" as const,
					label: "Event reference",
					description: "Related event",
					reference: { kind: "event-id" as const },
				},
				reference: {
					label: "Reference",
					type: "string" as const,
					description: "Related entity",
					reference: { required: true as const, kind: "entity-id" as const },
				},
				entityIds: {
					label: "References",
					type: "array" as const,
					description: "Ordered retained references",
					items: {
						label: "Reference",
						type: "string" as const,
						description: "Retained entity identity",
						reference: { required: true as const, kind: "entity-id" as const },
					},
				},
				groups: {
					label: "Groups",
					type: "array" as const,
					description: "Nested values",
					items: {
						label: "Group",
						type: "object" as const,
						description: "Nested group",
						properties: {
							summary: { label: "Summary", type: "string" as const, description: "Ordinary text" },
							eventReference: {
								type: "string" as const,
								label: "Event reference",
								description: "Related event",
								reference: { kind: "event-id" as const },
							},
							reference: {
								label: "Reference",
								type: "string" as const,
								description: "Related entity",
								reference: { required: true as const, kind: "entity-id" as const },
							},
						},
					},
				},
			},
		},
	},
};

const nestedValues = {
	summary: "ordinary-root",
	details: {
		reference: "entity-nested",
		summary: "ordinary-nested",
		eventReference: "event-nested",
		entityIds: ["entity-array-item", "entity-nested", "entity-array-item"],
		groups: [
			{
				reference: "entity-array-item",
				summary: "ordinary-array-item",
				eventReference: "event-array-item",
			},
		],
	},
};

it("collects nested entity references from objects and array items only", () => {
	const ids = collectEmbeddedEntityIds([
		{ properties: nestedValues, propertiesSchema: nestedReferenceSchema },
	]);

	expect(ids).toEqual(["entity-array-item", "entity-nested"]);
});

it.effect("fails when a required reference inside a nested array has no mapping", () =>
	Effect.gen(function* () {
		assertExitFails(
			yield* Effect.exit(
				rewritePropertyReferences(
					{ details: { entityIds: ["known", "missing"] } },
					nestedReferenceSchema,
					new Map([["known", "restored-known"]]),
					new Map(),
				),
			),
			new DataReferenceError({
				code: "missing_reference_mapping",
				message: "Missing entity reference mapping for 'missing'",
			}),
		);
	}),
);

it.effect("rewrites streamed event references without an event-sized identity map", () =>
	Effect.gen(function* () {
		const visited: string[] = [];
		const rewritten = yield* rewritePropertyReferences(
			{ label: "source-a", links: ["source-a", "deleted-source"] },
			schema,
			new Map(),
			new Map(),
			(id) => {
				visited.push(id);
				return `restored:${id}`;
			},
		);
		expect(rewritten).toEqual({
			label: "source-a",
			links: ["restored:source-a", "restored:deleted-source"],
		});
		expect(visited).toEqual(["source-a", "deleted-source"]);
	}),
);

const imageProperty = {
	label: "Image",
	properties: {},
	type: "object" as const,
	description: "Uploaded image",
	validation: { asset: true as const },
};

it.effect("leaves out only optional images without a mapping when asked to", () =>
	Effect.gen(function* () {
		const imagesSchema = {
			fields: {
				cover: imageProperty,
				details: {
					label: "Details",
					type: "object" as const,
					description: "Nested images",
					properties: {
						images: {
							label: "Images",
							items: imageProperty,
							type: "array" as const,
							description: "Uploaded images",
						},
					},
				},
			},
		};
		const missing = { type: "s3", key: "missing.png" };
		const remote = { type: "remote", url: "https://example.test/image.png" };
		const properties = {
			cover: missing,
			details: { images: [missing, { type: "s3", key: "kept.png", purpose: "cover" }, remote] },
		};
		const mapping = new Map([["s3:kept.png", { key: "sha", type: "s3" as const }]]);
		expect(yield* rewriteManagedAssetLocators(properties, imagesSchema, mapping, "omit")).toEqual({
			details: { images: [{ key: "sha", type: "s3", purpose: "cover" }, remote] },
		});

		const unmapped = new DataReferenceError({
			code: "missing_reference_mapping",
			message: "Missing asset reference mapping for 's3:missing.png'",
		});
		assertExitFails(
			yield* Effect.exit(rewriteManagedAssetLocators(properties, imagesSchema, mapping)),
			unmapped,
		);
		const requiredSchema = {
			fields: {
				cover: { ...imageProperty, validation: { asset: true as const, required: true as const } },
			},
		};
		assertExitFails(
			yield* Effect.exit(rewriteManagedAssetLocators(properties, requiredSchema, mapping, "omit")),
			unmapped,
		);

		const list = (minItems: number, images = properties.details.images) =>
			rewriteManagedAssetLocators(
				{ images },
				{
					fields: {
						images: { ...imagesSchema.fields.details.properties.images, validation: { minItems } },
					},
				},
				mapping,
				"omit",
			);
		expect((yield* list(2))["images"]).toHaveLength(2);
		expect((yield* list(3, [remote]))["images"]).toEqual([remote]);
		assertExitFails(
			yield* Effect.exit(list(3)),
			new DataReferenceError({
				code: "missing_reference_mapping",
				message: "Missing asset reference mappings leave fewer than 3 items in a list",
			}),
		);
	}),
);
