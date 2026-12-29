import { sendServerEvent } from "@ryot-io/umami/server";
import { landing, marketingHost, recipient } from "@ryot-io/umami/traffic";
import { Effect } from "effect";
import { HttpClient } from "effect/http";

import type { TPlanTypes, TProductTypes } from "~/drizzle/schema.server";
import { getServerVariables, paymentEnvironment } from "~/server/config.server";

import type { initialConversion } from "./conversion";
import type { PaymentEvent } from "./purchase";

export const reportConversion = Effect.fn(function* (
	name: NonNullable<ReturnType<typeof initialConversion>>,
	event: PaymentEvent,
	product: TProductTypes,
	plan: TPlanTypes,
	source: null | string,
) {
	const { provider } = event;
	if (
		paymentEnvironment(provider) !== "production" ||
		!marketingHost(URL.parse(getServerVariables().FRONTEND_URL)?.hostname ?? "")
	) {
		return;
	}
	const http = yield* HttpClient.HttpClient;
	const data = {
		plan,
		product,
		provider,
		...(name === "purchase-completed" ? event.charge : undefined),
		...Object.fromEntries(new URLSearchParams(source ?? "")),
	};
	yield* sendServerEvent(http, recipient, {
		name,
		data,
		website: landing,
		hostname: "ryot.io",
		url: source ? `/checkout?${source}` : "/checkout",
	}).pipe(
		Effect.catchCause(() => Effect.logWarning("Conversion submission failed")),
		Effect.forkDetach,
	);
});
