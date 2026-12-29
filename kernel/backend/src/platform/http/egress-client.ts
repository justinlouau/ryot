import { Effect, Layer } from "effect";

import { AppConfig } from "../config/service";
import { egressHttpClientLayer } from "../egress/http-client";
import { EgressProbe } from "../egress/reachability";
import { EgressResolver } from "../egress/resolver";

export const EgressHttpClientLive = Layer.unwrap(
	Effect.map(AppConfig, ({ server }) =>
		egressHttpClientLayer(server.egressAllowedNetworks).pipe(
			Layer.provide([EgressResolver.layer, EgressProbe.layer]),
		),
	),
);
