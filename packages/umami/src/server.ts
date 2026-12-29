import { Effect, Schema } from "effect";
import { type HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const decodeReceipt = HttpClientResponse.schemaBodyJson(
	Schema.Struct({ sessionId: Schema.String }),
);

export const sendServerEvent = (
	http: HttpClient.HttpClient,
	recipient: string,
	payload: {
		url: string;
		name: string;
		website: string;
		hostname: string;
		timestamp?: number;
		data: Record<string, string | number>;
	},
) =>
	http
		.execute(
			HttpClientRequest.post(`${recipient}/api/send`).pipe(
				HttpClientRequest.setHeader("user-agent", "Ryot/1.0 (aggregate usage)"),
				HttpClientRequest.bodyJsonUnsafe({
					type: "event",
					payload: { ...payload, ip: "127.0.0.1" },
				}),
			),
		)
		.pipe(
			Effect.flatMap(HttpClientResponse.filterStatusOk),
			Effect.flatMap(decodeReceipt),
			Effect.timeout("10 seconds"),
		);
