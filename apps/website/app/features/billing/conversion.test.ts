import { expect, test } from "bun:test";

import { charge, checkoutAcquisition, initialConversion, trialAttribution } from "./conversion";

test("uses the provider's minor units and omits invalid or unpaid amounts", () => {
	expect(charge(1234, "usd")).toEqual({ revenue: 12.34, currency: "USD" });
	expect(charge(1200, "JPY")).toEqual({ revenue: 1200, currency: "JPY" });
	expect(charge(0, "USD")).toBeUndefined();
	expect(charge(-4, "USD")).toBeUndefined();
	expect(charge(100, "invalid")).toBeUndefined();
	expect(charge(Number.NaN, "USD")).toBeUndefined();
});
test("a subscription update before the first paid order cannot consume a trial conversion", () => {
	const pending = { awaitingFirstPayment: true };
	const paid = { orderId: "sale", charge: charge(500, "USD") };
	const trial = { orderId: "trial" };
	expect(initialConversion(undefined, trial, true)).toBe("trial-activated");
	expect(initialConversion(undefined, trial, false)).toBeUndefined();
	expect(initialConversion(pending, trial, true)).toBeUndefined();
	expect(initialConversion(pending, {}, false)).toBeUndefined();
	expect(initialConversion(pending, trial, false)).toBeUndefined();
	expect(initialConversion(pending, paid, false)).toBe("purchase-completed");
	expect(initialConversion({ awaitingFirstPayment: false }, paid, false)).toBeUndefined();
	expect(initialConversion(undefined, paid, false)).toBe("purchase-completed");
});

test("a reused checkout keeps its first campaign and an expired one cannot credit the next sale", () => {
	const previous = { id: "old", acquisition: "utm_source=docs" };
	const source = "utm_source=reddit&private=secret";
	expect(checkoutAcquisition(previous, "old", source)).toBe(previous.acquisition);
	expect(checkoutAcquisition(previous, "new", source)).toBe("utm_source=reddit");
	expect(checkoutAcquisition({ ...previous, acquisition: null }, "old", source)).toBe(
		"utm_source=reddit",
	);
	expect(checkoutAcquisition(undefined, "new", "email=private")).toBeNull();
	expect(checkoutAcquisition(undefined, "new", null)).toBeNull();
});

test("trial attribution ends on cancellation or payment, including for untagged trials", () => {
	const source = "utm_campaign=launch";
	const checkout = { acquisition: source };
	const active = { ...checkout, awaitingFirstPayment: true };
	const cleared = { acquisition: null, awaitingFirstPayment: false };
	expect(trialAttribution(undefined, checkout, "trial-activated", null).fields).toEqual(active);
	expect(trialAttribution(undefined, undefined, "trial-activated", null).fields).toEqual({
		acquisition: null,
		awaitingFirstPayment: true,
	});
	expect(trialAttribution(active, undefined, undefined, null).fields).toEqual(active);
	expect(trialAttribution(active, undefined, undefined, new Date(0)).fields).toEqual(cleared);
	expect(trialAttribution(active, undefined, "purchase-completed", null)).toEqual({
		source,
		fields: cleared,
	});
	expect(trialAttribution(undefined, checkout, "purchase-completed", null)).toEqual({
		source,
		fields: cleared,
	});
	expect(trialAttribution(cleared, undefined, undefined, null).fields).toEqual(cleared);
});
