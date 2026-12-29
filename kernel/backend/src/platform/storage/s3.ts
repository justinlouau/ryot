import { BadRequest, badRequest } from "@ryot-io/contract/errors";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { S3Client } from "bun";
import {
	Context,
	Effect,
	Layer,
	Option,
	Predicate,
	Redacted,
	Schedule,
	Schema,
	Stream,
} from "effect";
import {
	FetchHttpClient,
	HttpBody,
	HttpClient,
	type HttpClientError,
	HttpClientRequest,
} from "effect/http";

import { AppConfig } from "../config/service";
import { deleteFailed, missingObject, writeFailed } from "./errors";

class S3WriteFailed extends Schema.TaggedError<S3WriteFailed, { readonly brand: unique symbol }>()(
	"S3WriteFailed",
	{ code: Schema.String },
) {}

class S3DeleteFailed extends Schema.TaggedError<
	S3DeleteFailed,
	{ readonly brand: unique symbol }
>()("S3DeleteFailed", { missing: Schema.Boolean }) {}

const uploadRetry = Schedule.exponential("200 millis").pipe(
	Schedule.while(HttpClient.retryAfterAtMost("5 seconds")),
);

const errorCode = (error: unknown) => {
	if (Predicate.hasProperty(error, "code") && typeof error.code === "string") {
		return error.code;
	}
	return error instanceof Error ? error.name : "unknown";
};

/** A request's error names its URL, which holds the signature, so only the underlying cause's code is logged. */
const transportErrorCode = ({ reason }: HttpClientError.HttpClientError) =>
	errorCode("cause" in reason ? reason.cause : reason);

/** Answers a write failure without its reason, which only the log keeps. */
const reportWriteFailure = (error: unknown) => {
	if (!(error instanceof S3WriteFailed)) {
		return Effect.fail(error instanceof BadRequest ? error : writeFailed());
	}
	return Effect.logError("S3 write failed").pipe(
		Effect.annotateLogs({ code: error.code }),
		Effect.andThen(Effect.fail(writeFailed())),
	);
};

const isMissingObjectError = (error: unknown) => {
	if (typeof error !== "object" || error === null) {
		return false;
	}
	const details = error as {
		code?: string;
		status?: number;
		message?: string;
		statusCode?: number;
	};
	return (
		details.code === "NoSuchKey" ||
		details.code === "NotFound" ||
		details.status === 404 ||
		details.statusCode === 404 ||
		(typeof details.message === "string" && /\b(?:NoSuchKey|NotFound|404)\b/.test(details.message))
	);
};

export class S3Service extends Context.Service<S3Service>()(
	"@ryot-io/kernel-backend/platform/storage/s3/S3Service",
	{
		make: Effect.gen(function* () {
			const config = yield* AppConfig;
			const uploads = (yield* HttpClient.HttpClient).pipe(
				HttpClient.retryTransient({ times: 3, schedule: uploadRetry }),
			);
			const client = Option.match(config.fileStorage.s3, {
				onNone: () => null,
				onSome: ({ url, region, bucketName, accessKeyId, secretAccessKey }) =>
					new S3Client({
						endpoint: url,
						bucket: bucketName,
						...Option.match(region, { onNone: () => ({}), onSome: (value) => ({ region: value }) }),
						accessKeyId: Redacted.value(accessKeyId),
						secretAccessKey: Redacted.value(secretAccessKey),
					}),
			});

			const isConfigured = client !== null;
			const requireConfigured: Effect.Effect<S3Client, BadRequest> = Effect.suspend(() =>
				client
					? Effect.succeed(client)
					: Effect.fail(badRequest(kernelMessage("error.storage.not-configured"))),
			);

			const presignDownload = Effect.fn("S3Service.presignDownload")(function* (
				key: string,
				expiresInSeconds: number,
				contentDisposition?: string,
			) {
				const configuredClient = yield* requireConfigured;
				return yield* Effect.sync(() =>
					configuredClient
						.file(key)
						.presign({
							expiresIn: expiresInSeconds,
							...(contentDisposition === undefined ? {} : { contentDisposition }),
						}),
				).pipe(Effect.orDie);
			});

			const statObject = Effect.fn("S3Service.statObject")(function* (key: string) {
				const configuredClient = yield* requireConfigured;
				return yield* Effect.tryPromise({
					catch: missingObject,
					try: () => configuredClient.file(key).stat(),
				});
			});

			const openObject = Effect.fn("S3Service.openObject")(function* (key: string) {
				const configuredClient = yield* requireConfigured;
				return Stream.fromReadableStream({
					onError: missingObject,
					evaluate: () => configuredClient.file(key).stream(),
				});
			});

			const writeObject = Effect.fn("S3Service.writeObject")(function* (
				key: string,
				stream: Stream.Stream<Uint8Array, unknown>,
				contentType: string,
			) {
				const configuredClient = yield* requireConfigured;
				const writer = configuredClient.file(key).writer({ type: contentType });
				const upload = Stream.runForEach(stream, (chunk) =>
					Effect.tryPromise({
						try: () => Promise.resolve(writer.write(chunk)),
						catch: (error) => new S3WriteFailed({ code: errorCode(error) }),
					}),
				).pipe(
					Effect.andThen(
						Effect.tryPromise({
							try: () => Promise.resolve(writer.end()),
							catch: (error) => new S3WriteFailed({ code: errorCode(error) }),
						}),
					),
					Effect.catch(reportWriteFailure),
				);
				yield* upload.pipe(
					Effect.catchCause((cause) =>
						Effect.promise(() =>
							Promise.resolve(writer.end(new Error("S3 object write failed"))),
						).pipe(Effect.ignoreCause, Effect.andThen(Effect.failCause(cause))),
					),
				);
			});

			const writeObjectIfAbsent = Effect.fn("S3Service.writeObjectIfAbsent")(function* (
				key: string,
				stream: Stream.Stream<Uint8Array, unknown>,
				contentType: string,
				contentLength: number,
			) {
				const configuredClient = yield* requireConfigured;
				const body = new Uint8Array(contentLength);
				let offset = 0;
				yield* Stream.runForEach(stream, (chunk) =>
					Effect.suspend(() => {
						if (offset + chunk.byteLength > body.byteLength) {
							return Effect.fail(writeFailed());
						}
						body.set(chunk, offset);
						offset += chunk.byteLength;
						return Effect.void;
					}),
				).pipe(Effect.mapError(writeFailed));
				if (offset !== body.byteLength) {
					return yield* writeFailed();
				}
				const uploadUrl = configuredClient
					.file(key)
					.presign({ method: "PUT", type: contentType, expiresIn: 15 * 60 });
				const request = HttpClientRequest.make("PUT")(uploadUrl).pipe(
					HttpClientRequest.setHeaders({ "if-none-match": "*" }),
					HttpClientRequest.setBody(HttpBody.uint8Array(body, contentType)),
				);
				return yield* uploads.execute(request).pipe(
					Effect.mapError((error) => new S3WriteFailed({ code: transportErrorCode(error) })),
					Effect.flatMap(({ status }) => {
						if (status === 412) {
							return Effect.succeed(false);
						}
						return status >= 200 && status < 300
							? Effect.succeed(true)
							: Effect.fail(new S3WriteFailed({ code: String(status) }));
					}),
					Effect.catch(reportWriteFailure),
				);
			});

			const deleteObject = Effect.fn("S3Service.deleteObject")(function* (key: string) {
				const configuredClient = yield* requireConfigured;
				yield* Effect.tryPromise({
					try: () => configuredClient.file(key).delete(),
					catch: (cause) => new S3DeleteFailed({ missing: isMissingObjectError(cause) }),
				}).pipe(
					Effect.catch((error) => (error.missing ? Effect.void : Effect.fail(deleteFailed()))),
				);
			});

			return {
				statObject,
				openObject,
				writeObject,
				deleteObject,
				isConfigured,
				presignDownload,
				writeObjectIfAbsent,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(FetchHttpClient.layer));
}
