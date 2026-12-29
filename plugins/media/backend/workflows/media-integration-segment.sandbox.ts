import { defineWorkflow, Effect, selectExecutable } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";

import { applyMediaSegment } from "../imports/application-segment";
import {
	MediaApplicationInput,
	MediaApplicationOutput,
	MediaIntegrationCollectionInput,
	MediaIntegrationCollectionOutput,
} from "../imports/process";
import { mediaIntegrations } from "../imports/references";
import { collectMediaIntegrationWindows } from "../integrations/collection";
import { scheduledMediaIntegrationAdapters } from "../integrations/providers";
import type { MediaIntegrationConfirmation } from "../integrations/schemas";

export default defineWorkflow({
	slug: "media-integration-segment",
	name: "Collect and apply bounded media integration windows",
	input: Schema.Union([MediaApplicationInput, MediaIntegrationCollectionInput]),
	output: Schema.Union([MediaApplicationOutput, MediaIntegrationCollectionOutput]),
	run: (input, step) =>
		"carry" in input
			? Effect.gen(function* () {
					return { output: yield* collectMediaIntegrationWindows(input, step) };
				})
			: Effect.gen(function* () {
					if (!input.integrationScriptSlug) {
						throw new Error("Media integration application is missing its admitted adapter");
					}
					const { integrationScriptSlug } = input;
					const adapter = selectExecutable(mediaIntegrations, integrationScriptSlug);
					const confirm = scheduledMediaIntegrationAdapters.has(integrationScriptSlug)
						? function* (
								ingestionConfirmation: typeof MediaIntegrationConfirmation.Type,
								batch: number,
							) {
								return yield* step.activity(
									`confirm:${batch}:${ingestionConfirmation.part}`,
									adapter,
									{ ingestionConfirmation },
								);
							}
						: undefined;
					return { output: yield* applyMediaSegment(input, step, confirm) };
				}),
});
