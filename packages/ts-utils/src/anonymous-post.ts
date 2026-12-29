import { Effect, ManagedRuntime } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

const runtime = ManagedRuntime.make(FetchHttpClient.layer);

export function postAnonymousJson(
	url: string,
	body: object,
	onComplete?: (status: number | undefined) => void,
) {
	runtime.runFork(
		HttpClient.execute(
			HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
		).pipe(
			Effect.provideService(HttpClient.TracerPropagationEnabled, false),
			Effect.provideService(FetchHttpClient.RequestInit, {
				keepalive: true,
				redirect: "error",
				credentials: "omit",
				referrerPolicy: "no-referrer",
			}),
			Effect.flatMap((response) => response.text.pipe(Effect.as(response.status))),
			Effect.timeout("10 seconds"),
			Effect.matchCause({
				onFailure: () => onComplete?.(undefined),
				onSuccess: (status) => onComplete?.(status),
			}),
		),
	);
}
