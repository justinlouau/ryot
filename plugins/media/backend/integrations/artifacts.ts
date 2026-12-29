import type { SandboxScratchManifest } from "@ryot-io/plugin-backend-sdk/filesystem";
import { readWebhookDelivery, writeImportCapture } from "@ryot-io/plugin-backend-sdk/imports";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";

import { normalizeMediaRecords, serializeMediaRecords } from "../imports/collection";
import type { MediaIntegrationAdapterResult } from "../imports/schemas";
import type { SinkInput, WebhookDelivery } from "./shared";

export const captureIntegrationRecords = Effect.fn(function* (
	source: string,
	result: SandboxScratchManifest | MediaIntegrationAdapterResult,
) {
	if ("chunkFiles" in result) {
		return result;
	}
	const records = normalizeMediaRecords(result, 0, source, 0, "retain");
	if (!records.length) {
		return { chunkFiles: [], advancedAt: DateTime.formatIso(yield* DateTime.now) };
	}
	return {
		...(result.sourceFailure ? { sourceFailure: result.sourceFailure } : {}),
		...(yield* writeImportCapture([
			{ name: "records.jsonl", contents: yield* serializeMediaRecords(records) },
		])),
		advancedAt: DateTime.formatIso(yield* DateTime.now),
	};
});
/** Runs a sink's adapter on its delivery and when it arrived. */
export const captureSinkRecords = <Failure, Requirements>(
	source: string,
	{ receivedAt }: typeof SinkInput.Type,
	collect: (
		delivery: WebhookDelivery,
		receivedAt: string,
	) => Effect.Effect<MediaIntegrationAdapterResult, Failure, Requirements>,
) =>
	readWebhookDelivery.pipe(
		Effect.flatMap((delivery) => collect(delivery, receivedAt)),
		Effect.flatMap((result) => captureIntegrationRecords(source, result)),
		Effect.map((output) => ({ output })),
	);
export const captureIntegrationWindow = Effect.fn(function* (
	source: string,
	result: MediaIntegrationAdapterResult,
	carry: null | string,
	eventIndexBase?: number,
) {
	const chunks = [
		{
			name: "records.jsonl",
			contents: yield* serializeMediaRecords(
				normalizeMediaRecords(result, 0, source, eventIndexBase ?? 0, "retain"),
			),
		},
	];
	if (carry !== null) {
		chunks.push({ contents: carry, name: "carry.json" });
	}
	return {
		...(yield* writeImportCapture(chunks)),
		carryFile: carry === null ? null : "carry.json",
		...(result.sourceFailure ? { sourceFailure: result.sourceFailure } : {}),
		advancedAt: DateTime.formatIso(yield* DateTime.now),
	};
});
