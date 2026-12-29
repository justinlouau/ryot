import { expect } from "bun:test";
import { tmpdir } from "node:os";

import { BunServices } from "@effect/platform-bun";
import type { IngestionCapture } from "@ryot-io/contract/modules/imports/ingestion";
import { ImportRunId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { it } from "@ryot-io/testing/effect-test";
import { Effect, FileSystem, Layer, Schema } from "effect";

import {
	ingestionPayloadDigest,
	IngestionPayloads,
} from "#modules/assets/storage/ingestion-payloads";
import { makeImportsRepositoryTestLayer } from "#modules/imports/repository.test-support";
import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import { createPluginConfigEncryption } from "#platform/config/plugin-config-encryption";
import { makeAppConfigLayer } from "#testing/effect";

import { IngestionCaptures } from "../capture-service";
import { ingestionTestScope, ingestionTestSource } from "../ingestion.test-support";
import { ImportSourceStateStore } from "./source-state-store";
import { ImportRunError } from "./workflow-errors";

const temporaryRoot = tmpdir();

const runStateCase = (changeInput: boolean) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const directory = yield* fs.makeTempDirectoryScoped({ directory: temporaryRoot });
		const original = `${directory}/source.csv`;
		yield* fs.writeFileString(original, "record,value\n1,example\n");
		const captures = new Map<string, IngestionCapture>();
		const bytes = new Map<string, Uint8Array>();
		let lot: null | "sink" | "yank" = null;
		type Capture = Parameters<IngestionCaptures["Service"]["publish"]>[0];
		const describe = (input: Capture) => ({
			locator: input.id,
			byteSize: input.bytes.byteLength,
			checksum: ingestionPayloadDigest(input.bytes),
		});
		const publish = (input: Capture) =>
			Effect.sync(() => {
				const capture: IngestionCapture = {
					id: input.id,
					phase: input.phase,
					state: input.state,
					ordinal: input.ordinal,
					payload: describe(input),
					checkpoint: input.checkpoint,
				};
				captures.set(input.id, capture);
				bytes.set(input.id, input.bytes);
				return capture;
			});
		const dependencies = Layer.mergeAll(
			makeImportsRepositoryTestLayer({
				getCapture: (_scope, id) => Effect.sync(() => captures.get(id) ?? null),
				getIntegrationInput: () =>
					Effect.sync(() => ({ lot, envelope: captures.get("admitted-envelope") ?? null })),
				listInputCopies: ({ ids, runIds }) =>
					Effect.sync(() =>
						runIds.flatMap((runId) =>
							ids.flatMap((id) => {
								const copy = bytes.get(id);
								const own = runId === ingestionTestScope.runId;
								return copy ? [{ id, runId, bytes: Buffer.from(own ? copy : "damaged") }] : [];
							}),
						),
					),
			}),
			Layer.mock(IngestionCaptures)({
				publish,
				prepare: (input) =>
					Effect.succeed({ ...input, recoverable: true, payload: describe(input) }),
				read: (_scope, id) =>
					Effect.sync(() => {
						const value = bytes.get(id);
						if (!value) {
							throw new Error("capture unavailable");
						}
						return Buffer.from(value);
					}),
			}),
			Layer.mock(IngestionPayloads)({
				writeTemporary: (value) =>
					Effect.gen(function* () {
						const path = yield* fs.makeTempFileScoped({ directory });
						yield* fs.writeFile(path, value);
						return path;
					}).pipe(Effect.orDie),
			}),
			Layer.mock(PluginConfigEncryptionKey)({
				load: Effect.succeed(
					createPluginConfigEncryption({ id: "test-key", key: new Uint8Array(32).fill(7) }),
				),
			}),
		);
		yield* Effect.gen(function* () {
			const store = yield* ImportSourceStateStore;
			const state = {
				...ingestionTestSource,
				namedArtifactPaths: { history: original },
				executionSettings: { userSettings: { timezone: "Pacific/Auckland" } },
			};
			yield* store.store({ state, scope: ingestionTestScope });
			const envelope = bytes.get("admitted-source");
			expect(envelope).toBeDefined();
			expect(new TextDecoder().decode(envelope)).not.toContain("private-credential");
			expect(new TextDecoder().decode(envelope)).not.toContain("Pacific/Auckland");
			expect(new TextDecoder().decode(envelope)).not.toContain(original);
			if (changeInput) {
				const exit = yield* store
					.store({
						scope: ingestionTestScope,
						state: { ...state, sourcePayload: { apiKey: "changed-credential" } },
					})
					.pipe(Effect.exit);
				assertExitFails(
					exit,
					new ImportRunError({ message: "Ingestion admitted input identity changed" }),
				);
				return;
			}
			yield* fs.remove(original);
			const recovered = yield* store.load(ingestionTestScope);
			expect(recovered.sourcePayload).toEqual({ apiKey: "private-credential" });
			expect(recovered.executionSettings.userSettings).toEqual({ timezone: "Pacific/Auckland" });
			assert(recovered.files["history"]);
			expect(new TextDecoder().decode(bytes.get(recovered.files["history"].locator))).toBe(
				"record,value\n1,example\n",
			);
			const readPayload = store
				.materializePayload(ingestionTestScope)
				.pipe(
					Effect.flatMap(fs.readFileString),
					Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))),
				);
			expect(yield* readPayload).toEqual({ apiKey: "private-credential" });
			lot = "yank";
			expect(yield* readPayload).toEqual({ integrationContext: {}, apiKey: "private-credential" });
			lot = "sink";
			const delivery = {
				rawBody: "--boundary\r\nß unparsed bytes\r\n",
				contentType: "multipart/form-data; boundary=boundary",
			};
			yield* publish(yield* store.sealEnvelope(ingestionTestScope, delivery));
			expect(yield* readPayload).toEqual({
				apiKey: "private-credential",
				integrationContext: delivery,
			});
			const waiting = yield* store.loadWaiting({
				userId: ingestionTestScope.userId,
				runIds: [ImportRunId.make("another-run"), ingestionTestScope.runId],
			});
			expect([...waiting.keys()]).toEqual([ingestionTestScope.runId]);
			expect(waiting.get(ingestionTestScope.runId)).toMatchObject({
				envelope: delivery,
				state: { sourcePayload: { apiKey: "private-credential" } },
			});
		}).pipe(
			Effect.provideContext(
				yield* Layer.build(
					Layer.effect(ImportSourceStateStore, ImportSourceStateStore.make).pipe(
						Layer.provide(dependencies),
					),
				),
			),
		);
	});

const platform = Layer.mergeAll(
	BunServices.layer,
	makeAppConfigLayer({ fileStorage: { localTempDir: temporaryRoot } }),
);

it.effect(
	"recovers admitted files after the original temporary file is deleted and keeps credentials encrypted",
	() =>
		Effect.gen(function* () {
			return yield* runStateCase(false).pipe(Effect.provideContext(yield* Layer.build(platform)));
		}),
);
it.effect("rejects changed admitted credentials on replay", () =>
	Effect.gen(function* () {
		return yield* runStateCase(true).pipe(Effect.provideContext(yield* Layer.build(platform)));
	}),
);
