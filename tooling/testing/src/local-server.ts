import {
	CreateBucketCommand,
	ListBucketsCommand,
	PutBucketCorsCommand,
	S3Client,
} from "@aws-sdk/client-s3";
import { Effect } from "effect";

const storageCredentials = { accessKeyId: "rustfsadmin", secretAccessKey: "rustfsadmin" };

type Storage = { readonly bucket: string; readonly endpoint: string };

export const createStorageBucket = ({ bucket, endpoint }: Storage) =>
	Effect.scoped(
		Effect.gen(function* () {
			const client = yield* Effect.acquireRelease(
				Effect.sync(
					() =>
						new S3Client({
							endpoint,
							region: "us-east-1",
							forcePathStyle: true,
							credentials: storageCredentials,
						}),
				),
				(acquired) => Effect.sync(() => acquired.destroy()),
			);
			const { Buckets: existing = [] } = yield* Effect.promise(() =>
				client.send(new ListBucketsCommand({})),
			);
			if (existing.some(({ Name }) => Name === bucket)) {
				return;
			}
			yield* Effect.promise(() => client.send(new CreateBucketCommand({ Bucket: bucket })));
			yield* Effect.promise(() =>
				client.send(
					new PutBucketCorsCommand({
						Bucket: bucket,
						CORSConfiguration: {
							CORSRules: [
								{ AllowedOrigins: ["*"], AllowedHeaders: ["*"], AllowedMethods: ["GET", "HEAD"] },
							],
						},
					}),
				),
			);
		}),
	);

export const localServerEnv = (input: {
	readonly port: number;
	readonly storage: Storage;
	readonly databaseUrl: string;
	readonly frontendUrl: string;
	readonly adminAccessToken: string;
}) => ({
	PORT: String(input.port),
	DATABASE_URL: input.databaseUrl,
	FRONTEND_URL: input.frontendUrl,
	FILE_STORAGE_S3_REGION: "us-east-1",
	FILE_STORAGE_S3_URL: input.storage.endpoint,
	SERVER_ADMIN_ACCESS_TOKEN: input.adminAccessToken,
	FILE_STORAGE_S3_BUCKET_NAME: input.storage.bucket,
	FILE_STORAGE_S3_ACCESS_KEY_ID: storageCredentials.accessKeyId,
	FILE_STORAGE_S3_SECRET_ACCESS_KEY: storageCredentials.secretAccessKey,
});
