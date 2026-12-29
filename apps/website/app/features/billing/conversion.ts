import { campaign } from "@ryot-io/umami/traffic";

import type { checkoutSession, customerPurchase } from "../../drizzle/schema.server";
import type { PaymentEvent } from "./purchase";

export function checkoutAcquisition(
	previous: undefined | Pick<typeof checkoutSession.$inferSelect, "id" | "acquisition">,
	id: string,
	source: unknown,
) {
	if (previous?.id === id && previous.acquisition) {
		return previous.acquisition;
	}
	return typeof source === "string" ? campaign(source) || null : null;
}

export function charge(amount: number, currency: string | undefined) {
	if (!currency || !/^[a-z]{3}$/i.test(currency) || !Number.isSafeInteger(amount) || amount <= 0) {
		return undefined;
	}
	const code = currency.toUpperCase();
	const { maximumFractionDigits = 2 } = new Intl.NumberFormat("en", {
		currency: code,
		style: "currency",
	}).resolvedOptions();
	return { currency: code, revenue: amount / 10 ** maximumFractionDigits };
}

export function initialConversion(
	purchase: undefined | Pick<typeof customerPurchase.$inferSelect, "awaitingFirstPayment">,
	event: Pick<PaymentEvent, "charge" | "orderId">,
	isTrial: boolean,
) {
	if (!event.orderId) {
		return undefined;
	}
	if (!purchase && isTrial) {
		return "trial-activated";
	}
	if (!isTrial && event.charge && (!purchase || purchase.awaitingFirstPayment)) {
		return "purchase-completed";
	}
	return undefined;
}

export function trialAttribution(
	purchase:
		undefined | Pick<typeof customerPurchase.$inferSelect, "acquisition" | "awaitingFirstPayment">,
	checkout: undefined | Pick<typeof checkoutSession.$inferSelect, "acquisition">,
	conversion: ReturnType<typeof initialConversion>,
	cancelledOn: Date | null,
) {
	const source = purchase?.acquisition ?? checkout?.acquisition ?? null;
	const awaitingFirstPayment =
		!cancelledOn &&
		(conversion === "trial-activated" ||
			(!!purchase?.awaitingFirstPayment && conversion !== "purchase-completed"));
	return {
		source,
		fields: { awaitingFirstPayment, acquisition: awaitingFirstPayment ? source : null },
	};
}
