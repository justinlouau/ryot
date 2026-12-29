import { connect } from "node:net";

import { Cache, Context, Duration, Effect, Exit, Layer, Schema } from "effect";

class EgressUnreachable extends Schema.TaggedError<
	EgressUnreachable,
	{ readonly brand: unique symbol }
>()("EgressUnreachable", {}) {}

export class EgressProbe extends Context.Service<
	EgressProbe,
	{
		/** Succeeds once a TCP connection opens, and closes it without sending anything. */
		readonly connect: (address: string, port: number) => Effect.Effect<void, EgressUnreachable>;
	}
>()("@ryot-io/kernel-backend/platform/egress/reachability/EgressProbe") {
	static readonly layer = Layer.succeed(this, {
		connect: (address, port) =>
			Effect.callback<void, EgressUnreachable>((resume) => {
				const socket = connect({ port, host: address });
				socket.once("connect", () => {
					socket.destroy();
					resume(Effect.void);
				});
				socket.once("error", () => resume(Effect.fail(new EgressUnreachable())));
				return Effect.sync(() => socket.destroy());
			}),
	});
}

const ATTEMPT_DELAY = Duration.millis(250);
const PROBE_TIMEOUT = Duration.seconds(3);

/**
 * Picks the address to pin when a hostname has several: the first that accepts a connection, tried
 * in order with a head start for the earlier ones. If none does, the request itself reports why.
 */
export const makeReachableAddress = Effect.gen(function* () {
	const probe = yield* EgressProbe;
	const reachable = yield* Cache.makeWith(
		(key: string) => {
			const [port, ...addresses] = key.split(" ");
			return Effect.raceAll(
				addresses.map((address, index) =>
					probe
						.connect(address, Number(port))
						.pipe(
							Effect.as(address),
							Effect.timeoutOrElse({
								duration: PROBE_TIMEOUT,
								orElse: () => Effect.fail(new EgressUnreachable()),
							}),
							Effect.delay(Duration.times(ATTEMPT_DELAY, index)),
						),
				),
			);
		},
		{
			capacity: 1_024,
			timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero),
		},
	);
	return (first: string, others: ReadonlyArray<string>, port: number) =>
		others.length === 0
			? Effect.succeed(first)
			: Cache.get(reachable, [port, first, ...others].join(" ")).pipe(
					Effect.orElseSucceed(() => first),
				);
});
