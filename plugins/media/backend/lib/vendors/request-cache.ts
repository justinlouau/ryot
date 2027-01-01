import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";

const RATE_LIMIT_CAPACITY = 500;
const RATE_LIMIT_REFILL_PER_SECOND = 500;
const RATE_LIMIT_RETRY_MILLIS = 20;

let rateLimitTokens = RATE_LIMIT_CAPACITY;
let rateLimitLastRefill = Date.now();

/** Token-bucket rate limiter for shared vendor API keys, so the built-in keys behave like
 * Jellyfin's and Seerr's shared-key defaults instead of failing on their rate limits.
 */
const acquireRateLimitToken = () =>
	Effect.gen(function* () {
		while (true) {
			const now = Date.now();
			const elapsedSeconds = (now - rateLimitLastRefill) / 1000;
			rateLimitLastRefill = now;
			rateLimitTokens = Math.min(
				RATE_LIMIT_CAPACITY,
				rateLimitTokens + elapsedSeconds * RATE_LIMIT_REFILL_PER_SECOND,
			);
			if (rateLimitTokens >= 1) {
				rateLimitTokens -= 1;
				return;
			}
			yield* Effect.sleep(`${RATE_LIMIT_RETRY_MILLIS} millis`);
		}
	});

type VendorCacheOptions = { readonly label: string; readonly ttlSeconds: number };

/** Caches a vendor JSON response using the sandbox's persisted cache.
 * Cache key includes label, path, and sorted params so per-language/per-query results are isolated.
 * Only successful payloads are cached; errors are passed through uncached.
 */
export const cachedVendorGet = <Data extends JsonValue>(
	host: Partial<Pick<ScriptHost, "getCachedValue" | "setCachedValue">>,
	options: VendorCacheOptions,
	path: string,
	params: Readonly<Record<string, string>>,
	fetch: () => Effect.Effect<unknown, unknown>,
) => {
	const sortedParams = Object.keys(params)
		.sort()
		.map((key) => `${key}=${encodeURIComponent(params[key] ?? "")}`)
		.join("&");
	const cacheKey = `tmdb:${options.label}:${path}?${sortedParams}`;

	const getCached = host.getCachedValue;
	const setCached = host.setCachedValue;

	if (!getCached || !setCached) {
		// Cache not available; fetch without caching
		return acquireRateLimitToken().pipe(Effect.flatMap(() => fetch()));
	}

	return getCached(cacheKey).pipe(
		Effect.flatMap((cached) => {
			const cachedValue = cached as Data | null;
			if (cachedValue !== null && cachedValue !== undefined) {
				return Effect.succeed(cachedValue);
			}
			return acquireRateLimitToken().pipe(
				Effect.flatMap(() =>
					fetch().pipe(
						Effect.flatMap((data) =>
							setCached(cacheKey, data as JsonValue, options.ttlSeconds).pipe(
								Effect.as(data as Data),
							),
						),
					),
				),
			);
		}),
	);
};
