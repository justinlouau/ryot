import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";

/** Token-bucket rate limiter for shared vendor API keys. Mirrors Seerr's recipe:
 * 50 requests per second refill, burst capacity of 20. Effect-native, no dependencies.
 */
class RateLimiter {
	private tokens: number = 500;
	private lastRefill: number = Date.now();

	acquire(): Effect.Effect<void, never> {
		const self = this;
		return Effect.gen(function* () {
			while (true) {
				const now: number = Date.now();
				const elapsed: number = (now - self.lastRefill) / 1000;
				self.lastRefill = now;
				self.tokens = Math.min(500, self.tokens + elapsed * 500);
				if (self.tokens >= 1) {
					self.tokens -= 1;
					return;
				}
				yield* Effect.sleep("20 millis");
			}
		});
	}
}

const rateLimiter = new RateLimiter();

type VendorCacheOptions = {
	readonly label: string;
	readonly ttlSeconds: number;
};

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
		return rateLimiter.acquire().pipe(Effect.flatMap(() => fetch()));
	}

	return getCached(cacheKey).pipe(
		Effect.flatMap((cached) => {
			const cachedValue = cached as Data | null;
			if (cachedValue !== null && cachedValue !== undefined) {
				return Effect.succeed(cachedValue);
			}
			return rateLimiter
				.acquire()
				.pipe(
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
