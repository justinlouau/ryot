import { UPLOAD_MAX_FILE_BYTES } from "@ryot-io/contract/modules/assets/upload-policy";
import { IngestionPayload, type IngestionScope } from "@ryot-io/contract/modules/imports/ingestion";
import { jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Context, Effect, FileSystem, Layer, Schema } from "effect";

import { IngestionPayloads } from "#modules/assets/storage/ingestion-payloads";
import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";

import { IngestionCaptures } from "../capture-service";
import { ImportsRepository } from "../repository";
import { ImportSourceState } from "./source-state";
import { ImportRunError } from "./workflow-errors";

const { namedArtifactPaths: _namedArtifactPaths, ...sourceFields } = ImportSourceState.fields;

const DurableSourceState = Schema.Struct({
	...sourceFields,
	files: Schema.Record(Schema.String, IngestionPayload),
});
const Ciphertext = Schema.Struct({
	keyId: Schema.String,
	nonce: Schema.String,
	ciphertext: Schema.String,
});
/** Names a run's admitted source payload to the operations its workflow calls. */
export const SOURCE_PAYLOAD_HANDLE = "source-payload";

const maximumStateBytes = 1024 * 1024;
const maximumEnvelopeBytes = 48 * 1024 * 1024;
const maximumFileBytes = UPLOAD_MAX_FILE_BYTES;
const encryptionPurpose = "ryot/ingestion/admitted-input";
const AdmittedEnvelope = Schema.Struct({ rawBody: Schema.String, contentType: Schema.String });

const SOURCE_CAPTURE = "admitted-source";
const ENVELOPE_CAPTURE = "admitted-envelope";

const decodeState = Schema.decodeEffect(Schema.fromJsonString(DurableSourceState));
const decodeEnvelope = Schema.decodeEffect(Schema.fromJsonString(AdmittedEnvelope));

export class ImportSourceStateStore extends Context.Service<ImportSourceStateStore>()(
	"@ryot-io/kernel-backend/modules/imports/runtime/source-state-store/ImportSourceStateStore",
	{
		make: Effect.gen(function* () {
			const captures = yield* IngestionCaptures;
			const payloads = yield* IngestionPayloads;
			const repository = yield* ImportsRepository;
			const keys = yield* PluginConfigEncryptionKey;
			const fs = yield* FileSystem.FileSystem;
			const decrypt = Effect.fnUntraced(function* (scope: IngestionScope, bytes: Uint8Array) {
				const envelope = yield* Schema.decodeEffect(Schema.fromJsonString(Ciphertext))(
					new TextDecoder().decode(bytes),
				);
				return yield* (yield* keys.load).decryptWithSubkey(encryptionPurpose, envelope, scope);
			});
			const load = Effect.fn("ImportSourceStateStore.load")(function* (scope: IngestionScope) {
				const bytes = yield* captures.read(scope, SOURCE_CAPTURE, maximumStateBytes);
				return yield* decodeState(yield* decrypt(scope, bytes));
			});
			/** Stores the state with its input files: those at local paths, and those already captured as `files`. */
			const store = Effect.fn("ImportSourceStateStore.store")(function* (input: {
				scope: IngestionScope;
				state: ImportSourceState;
				files?: Readonly<Record<string, IngestionPayload>>;
			}) {
				const { namedArtifactPaths, ...state } = input.state;
				const entries = Object.entries(namedArtifactPaths).sort(([a], [b]) =>
					compareCodeUnits(a, b),
				);
				if (entries.length > 32) {
					return yield* new ImportRunError({ message: "Too many ingestion input files" });
				}
				const files: Record<string, IngestionPayload> = { ...input.files };
				for (const [index, [key, path]] of entries.entries()) {
					const info = yield* fs.stat(path);
					if (Number(info.size) > maximumFileBytes) {
						return yield* new ImportRunError({
							message: "Ingestion input file exceeds its byte limit",
						});
					}
					const capture = yield* captures.publish({
						state: "sealed",
						checkpoint: null,
						ordinal: index + 1,
						scope: input.scope,
						phase: "collection",
						id: `admitted-file:${key}`,
						maxBytes: maximumFileBytes,
						bytes: yield* fs.readFile(path),
					});
					if (capture.payload) {
						files[key] = capture.payload;
					}
				}
				const durable = { ...state, files };
				const previous = yield* repository.getCapture(input.scope, SOURCE_CAPTURE);
				if (previous) {
					if (!jsonValueEquals(yield* load(input.scope), durable)) {
						return yield* new ImportRunError({
							message: "Ingestion admitted input identity changed",
						});
					}
					return yield* Effect.void;
				}
				const plaintext = yield* Schema.encodeEffect(Schema.fromJsonString(DurableSourceState))(
					durable,
				);
				const encrypted = yield* (yield* keys.load).encryptWithSubkey(
					encryptionPurpose,
					plaintext,
					input.scope,
				);
				yield* captures.publish({
					ordinal: 0,
					state: "sealed",
					checkpoint: null,
					scope: input.scope,
					id: SOURCE_CAPTURE,
					phase: "collection",
					maxBytes: maximumStateBytes,
					bytes: new TextEncoder().encode(stableStringify(encrypted)),
					inputFingerprint: yield* (yield* keys.load).fingerprint(durable),
				});
				return yield* Effect.void;
			});
			/** Encrypts a delivery as the capture its run is admitted with. */
			const sealEnvelope = Effect.fn("ImportSourceStateStore.sealEnvelope")(function* (
				scope: IngestionScope,
				input: typeof AdmittedEnvelope.Type,
			) {
				const plaintext = yield* Schema.encodeEffect(Schema.fromJsonString(AdmittedEnvelope))(
					input,
				);
				const encrypted = yield* (yield* keys.load).encryptWithSubkey(
					encryptionPurpose,
					plaintext,
					scope,
				);
				return yield* captures.prepare({
					scope,
					ordinal: 33,
					state: "sealed",
					checkpoint: null,
					phase: "collection",
					id: ENVELOPE_CAPTURE,
					maxBytes: maximumEnvelopeBytes,
					bytes: new TextEncoder().encode(stableStringify(encrypted)),
					inputFingerprint: yield* (yield* keys.load).fingerprint(input),
				});
			});
			const loadEnvelope = Effect.fn("ImportSourceStateStore.loadEnvelope")(function* (
				scope: IngestionScope,
			) {
				const bytes = yield* captures.read(scope, ENVELOPE_CAPTURE, maximumEnvelopeBytes);
				return yield* decodeEnvelope(yield* decrypt(scope, bytes));
			});
			/** Loads what waiting deliveries were admitted with in one read, leaving out any that can't be opened. */
			const loadWaiting = Effect.fn("ImportSourceStateStore.loadWaiting")(function* (input: {
				userId: IngestionScope["userId"];
				runIds: ReadonlyArray<IngestionScope["runId"]>;
			}) {
				const copies = yield* repository.listInputCopies({
					...input,
					ids: [SOURCE_CAPTURE, ENVELOPE_CAPTURE],
				});
				const copyOf = (runId: IngestionScope["runId"], id: string) =>
					copies.find((copy) => copy.runId === runId && copy.id === id)?.bytes;
				const loaded = yield* Effect.forEach(
					input.runIds,
					Effect.fnUntraced(
						function* (runId) {
							const scope = { runId, userId: input.userId };
							const source = copyOf(runId, SOURCE_CAPTURE);
							const envelope = copyOf(runId, ENVELOPE_CAPTURE);
							return source && envelope
								? {
										runId,
										state: yield* decodeState(yield* decrypt(scope, source)),
										envelope: yield* decodeEnvelope(yield* decrypt(scope, envelope)),
									}
								: null;
						},
						Effect.orElseSucceed(() => null),
					),
				);
				return new Map(loaded.flatMap((waiting) => (waiting ? [[waiting.runId, waiting]] : [])));
			});
			/** What the source handle reads: the admitted source payload, and for an integration run its delivery. */
			const materializePayload = Effect.fn("ImportSourceStateStore.materializePayload")(function* (
				scope: IngestionScope,
			) {
				const { sourcePayload } = yield* load(scope);
				const integration = yield* repository.getIntegrationInput(scope);
				const payload =
					integration === null || integration.lot === null
						? sourcePayload
						: {
								...sourcePayload,
								integrationContext: integration.envelope ? yield* loadEnvelope(scope) : {},
							};
				return yield* payloads.writeTemporary(new TextEncoder().encode(stableStringify(payload)));
			});
			return { load, store, loadWaiting, loadEnvelope, sealEnvelope, materializePayload };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(
			Layer.mergeAll(
				IngestionCaptures.layer,
				IngestionPayloads.layer,
				ImportsRepository.layer,
				PluginConfigEncryptionKey.layer,
			),
		),
	);
}
