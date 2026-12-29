import { expect } from "bun:test";

import { driveWorkflowReplay } from "@ryot-io/plugin-backend-sdk/testing";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";
import { assert } from "@ryot-io/testing/assert";
import { it } from "@ryot-io/testing/effect-test";
import { Effect } from "effect";

import { mediaImportTestCommand } from "../imports/ingestion.test-support";
import workflow from "./media-import-application.sandbox";

it.live("saves its progress without the issues its batches already recorded", () =>
	Effect.gen(function* () {
		const batches = 49;
		let prepared = 0;
		let applied = 0;
		const checkpoints: JsonValue[] = [];
		const envelope = yield* driveWorkflowReplay(
			(input: Parameters<typeof workflow.run>[0], host, execution) =>
				workflow.run(input, host, execution).pipe(
					Effect.tap((result) =>
						Effect.sync(() => {
							if (result.state === "checkpoint") {
								checkpoints.push(result.checkpoint);
							}
						}),
					),
				),
			{
				page: 0,
				batch: 0,
				offset: 0,
				ordinal: 64,
				itemIndex: 0,
				runId: "run",
				openDay: null,
				dedupKey: null,
				integrationScriptSlug: null,
				command: mediaImportTestCommand(),
				run: { pages: 1, prefix: "source" },
			},
			(request): JsonValue => {
				if (request.kind === "activity") {
					if (request.args.scriptSlug !== "import.read-batch") {
						return { chunkHandles: ["writes"] };
					}
					prepared++;
					return {
						openDay: null,
						dedupKey: null,
						itemIndex: prepared,
						offset: prepared * 10,
						done: prepared === batches,
						chunkHandles: ["source-batch"],
						batch: {
							failures: [],
							totalItems: 0,
							shortVideos: [],
							entityGroups: [],
							recordedCopies: [],
						},
					};
				}
				if (request.name.startsWith("progress")) {
					return { recorded: true };
				}
				if (!request.name.startsWith("apply:")) {
					return { handle: "handle", captureId: "capture", inputFingerprint: "fingerprint" };
				}
				applied++;
				return {
					summary: [],
					confirmed: [],
					issues: [
						{
							severity: "error",
							id: `watch-${applied}`,
							recordKind: "media-history",
							operationId: `watch-${applied}`,
							reason: { key: null, code: applied === 1 ? "source-fetch-failed" : "unmatched" },
							attribution: {
								recordId: `watch-${applied}`,
								sourceLabel: "Unmatched episode",
								sourceIdentifier: `watch-${applied}`,
							},
						},
					],
				};
			},
		);
		expect(checkpoints).toEqual([
			{
				page: 0,
				batch: 48,
				offset: 480,
				done: false,
				ordinal: 160,
				openDay: null,
				itemIndex: 48,
				dedupKey: null,
				incomplete: true,
			},
		]);
		assert(envelope.state === "completed");
		expect(envelope.output).toMatchObject({ page: 1, batch: 49, done: true, incomplete: true });
		expect(applied).toBe(batches);
	}),
);
