import { expect } from "bun:test";

import PurchaseCompleteEmail from "@ryot-io/email-templates/emails/purchase-complete";
import { randomUuid } from "@ryot-io/testing/random";
import { webRequest } from "@ryot-io/testing/web-request";
import { DateTime, Effect } from "effect";

import { findPaymentPlan } from "../../../app/features/billing/catalog";
import { signInThroughWebsite, startWebsite } from "../support/harness";
import { deliverPaddleEvent, deliverPolarEvent } from "../support/payments";
import { websiteTest } from "../support/test";

function priceFor(provider: "polar" | "paddle", product: string, plan: string) {
	const id = findPaymentPlan(
		provider,
		"sandbox",
		(type, price) => type === product && price.name === plan,
		["active"],
	)?.price.priceId;
	if (!id) {
		throw new Error("Missing checkout price");
	}
	return id;
}

websiteTest((test) => {
	test.effect("local billing endpoints require loopback and both providers in sandbox mode", () =>
		Effect.gen(function* () {
			const site = yield* startWebsite();
			expect((yield* site.checkConfig({})).exitCode).toBe(0);
			for (const override of [
				{ BILLING_SANDBOX_URL: "http://example.org" },
				{ POLAR_SANDBOX: "false" },
				{ PADDLE_SANDBOX: "false" },
			]) {
				expect((yield* site.checkConfig(override)).exitCode).not.toBe(0);
			}
		}),
	);
	test.effect(
		"requires a billing reference for open purchases while preserving closed history",
		() =>
			Effect.gen(function* () {
				const site = yield* startWebsite();
				const email = `${yield* randomUuid}@ryot.test`;
				yield* signInThroughWebsite(site, email);
				const customerId = yield* site.customerIdFor(email);
				const purchase = { customerId, planType: "monthly", productType: "cloud" } as const;
				yield* site.insertPurchase({ ...purchase, cancelledOn: yield* DateTime.nowAsDate });
				yield* Effect.flip(site.insertPurchase(purchase));
				expect(yield* site.purchasesFor(customerId)).toHaveLength(1);
			}),
	);

	test.effect(
		"preserves the original trial campaign until the first payment even when subscription updates arrive first",
		() =>
			Effect.gen(function* () {
				for (const provider of ["paddle", "polar"] as const) {
					const polar = provider === "polar";
					const deliver = polar ? deliverPolarEvent : deliverPaddleEvent;
					const site = yield* startWebsite({ polar });
					const email = (yield* randomUuid) + "@ryot.test";
					const cookie = yield* signInThroughWebsite(site, email);
					const customerId = yield* site.customerIdFor(email);
					const priceId = priceFor(provider, "self_hosted", "monthly");
					const response = yield* webRequest(
						new URL("/me?intent=" + (polar ? "checkoutPolar" : "checkoutPaddle"), site.origin),
						{
							method: "POST",
							redirect: "manual",
							headers: { Cookie: cookie },
							body: new URLSearchParams({
								priceId,
								source: "utm_source=reddit&email=private&utm_term=secret",
							}),
						},
					);
					expect(response.status).toBe(polar ? 302 : 200);
					const checkoutId = (yield* site.checkoutFor(customerId))?.id;
					if (!checkoutId) {
						throw new Error("Missing checkout");
					}
					const delivery = {
						customerId,
						subscriptionId: yield* randomUuid,
						providerCustomerId: yield* randomUuid,
					};
					expect(
						(yield* deliver(site.origin, {
							...delivery,
							checkoutId,
							status: "trialing",
							orderId: checkoutId,
							updatedOn: "2027-01-01T00:00:00Z",
						})).status,
					).toBe(200);
					const pending = { awaitingFirstPayment: true, acquisition: "utm_source=reddit" };
					expect(yield* site.purchasesFor(customerId)).toMatchObject([pending]);
					expect(yield* site.checkoutFor(customerId)).toBeUndefined();
					const active = { ...delivery, updatedOn: "2027-02-01T00:00:00Z" };
					expect((yield* deliver(site.origin, { ...active, kind: "resumed" })).status).toBe(200);
					expect(yield* site.purchasesFor(customerId)).toMatchObject([
						{ ...pending, isTrial: false },
					]);
					expect((yield* deliver(site.origin, active)).status).toBe(200);
					expect(yield* site.purchasesFor(customerId)).toMatchObject([
						{ acquisition: null, awaitingFirstPayment: false },
					]);
				}
			}),
	);
	test.effect("manual Pro grants allow one reusable Cloud checkout on either provider", () =>
		Effect.gen(function* () {
			for (const provider of ["paddle", "polar"] as const) {
				const polar = provider === "polar";
				const site = yield* startWebsite({ polar });
				const email = `${yield* randomUuid}@ryot.test`;
				const cookie = yield* signInThroughWebsite(site, email);
				const customerId = yield* site.customerIdFor(email);
				yield* site.giveProGrant(customerId);
				const checkout = (product: string, plan = "monthly") => {
					const priceId = priceFor(provider, product, plan);
					return webRequest(
						new URL("/me?intent=" + (polar ? "checkoutPolar" : "checkoutPaddle"), site.origin),
						{
							method: "POST",
							redirect: "manual",
							headers: { Cookie: cookie },
							body: new URLSearchParams({ priceId }),
						},
					);
				};
				expect((yield* checkout("self_hosted")).status).toBe(409);
				const attempts = yield* Effect.all([checkout("cloud"), checkout("cloud")], {
					concurrency: "unbounded",
				});
				expect(attempts.map((r) => r.status)).toEqual(polar ? [302, 302] : [200, 200]);
				expect(
					site.subscriptions.requests.filter(
						(r) => r.path === (polar ? "/v1/checkouts/" : "/transactions"),
					),
				).toHaveLength(1);
				yield* site.restart;
				if (polar) {
					const url = attempts[0].headers.get("location");
					expect(url).toBe(attempts[1].headers.get("location"));
					if (!url) {
						throw new Error("Missing checkout URL");
					}
					expect((yield* checkout("cloud")).headers.get("location")).toBe(url);
					const id = new URL(url).pathname.slice(1);
					site.setCheckoutStatus(id, "succeeded");
					expect((yield* checkout("cloud")).status).toBe(409);
					site.setCheckoutStatus(id, "expired");
					const next = yield* checkout("cloud");
					expect(next.status).toBe(302);
					expect(next.headers.get("location")).not.toBe(url);
				} else {
					const first = yield* Effect.promise(() => attempts[0].text());
					const changed = yield* checkout("cloud", "yearly");
					expect(changed.status).toBe(200);
					expect(yield* Effect.promise(() => changed.text())).toBe(first);
					expect(
						site.subscriptions.requests.filter((r) => r.path === "/transactions"),
					).toHaveLength(1);
					expect(site.subscriptions.requests.at(-1)?.body).toMatchObject({
						items: [{ price_id: priceFor(provider, "cloud", "yearly") }],
					});
				}
				expect((yield* site.customerFor(customerId)).unkeyKeyId).toBe("key_manual");
			}
		}),
	);

	test.effect(
		"targets the linked subscription, rejects conflicting sales and ignores stale provider state",
		() =>
			Effect.gen(function* () {
				const site = yield* startWebsite();
				for (const deliver of [deliverPaddleEvent, deliverPolarEvent]) {
					const email = `${yield* randomUuid}@ryot.test`;
					const cookie = yield* signInThroughWebsite(site, email);
					const customerId = yield* site.customerIdFor(email);
					const subscriptionId = yield* randomUuid;
					const delivery = { customerId, subscriptionId, providerCustomerId: yield* randomUuid };
					const periodEnd = "2030-02-10T09:30:00.000Z";
					const early = "2027-01-01T00:00:00.000Z";
					const latest = "2027-02-01T00:00:00.000Z";
					expect(
						(yield* deliver(site.origin, { ...delivery, owner: yield* randomUuid })).status,
					).toBe(503);
					expect(yield* site.purchasesFor(customerId)).toHaveLength(0);
					expect(
						(yield* deliver(site.origin, {
							...delivery,
							periodEnd,
							updatedOn: early,
							status: "trialing",
						})).status,
					).toBe(200);
					const [purchase] = yield* site.purchasesFor(customerId);
					expect(purchase).toMatchObject({
						isTrial: true,
						providerOrderId: null,
						providerSubscriptionId: subscriptionId,
						renewOn: DateTime.toDateUtc(DateTime.makeUnsafe(periodEnd)),
					});
					expect(
						(yield* deliver(site.origin, { ...delivery, subscriptionId: yield* randomUuid }))
							.status,
					).toBe(503);
					expect(
						(yield* deliver(site.origin, {
							...delivery,
							kind: "cancelled",
							subscriptionId: yield* randomUuid,
						})).status,
					).toBe(503);
					expect(yield* site.purchasesFor(customerId)).toEqual([purchase]);
					if (deliver === deliverPolarEvent) {
						for (const [index, status] of (
							["trial_ended", "incomplete", "incomplete_expired"] as const
						).entries()) {
							expect(
								(yield* deliver(site.origin, {
									...delivery,
									status,
									kind: "cancelled",
									updatedOn: `2027-01-1${index}T00:00:00Z`,
								})).status,
							).toBe(200);
							expect(yield* site.purchasesFor(customerId)).toMatchObject([
								{ isTrial: false, id: purchase.id, isSuspended: true, cancelledOn: null },
							]);
							expect(
								(yield* webRequest(new URL("/me?intent=regenerateProKey", site.origin), {
									method: "POST",
									headers: { Cookie: cookie },
								})).status,
							).toBe(409);
						}
					}
					const cancel = (id: string) =>
						webRequest(new URL(`/me?intent=cancelSubscription&purchase=${id}`, site.origin), {
							method: "POST",
							headers: { Cookie: cookie },
						});
					expect((yield* cancel(yield* randomUuid)).status).toBe(400);
					expect((yield* cancel(purchase.id)).status).toBe(200);
					expect(site.subscriptions.requests.at(-1)?.path).toBe(
						deliver === deliverPaddleEvent
							? `/subscriptions/${subscriptionId}/cancel`
							: `/v1/subscriptions/${subscriptionId}`,
					);
					expect(
						(yield* deliver(site.origin, { ...delivery, kind: "cancelled", updatedOn: latest }))
							.status,
					).toBe(200);
					expect((yield* deliver(site.origin, { ...delivery, updatedOn: early })).status).toBe(200);
					expect((yield* site.purchasesFor(customerId))[0].cancelledOn).toEqual(
						DateTime.toDateUtc(DateTime.makeUnsafe(latest)),
					);
					expect(
						(yield* deliver(site.origin, {
							...delivery,
							periodEnd,
							kind: "resumed",
							cancelAtEnd: true,
							updatedOn: "2027-03-01T00:00:00Z",
						})).status,
					).toBe(200);
					expect((yield* site.purchasesFor(customerId))[0]).toMatchObject({
						id: purchase.id,
						cancelledOn: null,
						endsOn: DateTime.toDateUtc(DateTime.makeUnsafe(periodEnd)),
					});
					expect((yield* cancel(purchase.id)).status).toBe(409);
				}
			}),
	);
	test.effect("retries failed fulfillment and ignores purchase replay for Paddle and Polar", () =>
		Effect.gen(function* () {
			const website = yield* startWebsite();
			for (const deliver of [deliverPaddleEvent, deliverPolarEvent]) {
				const email = `${yield* randomUuid}@ryot.test`;
				yield* signInThroughWebsite(website, email);
				const customerId = yield* website.customerIdFor(email);
				const delivery = {
					customerId,
					eventId: yield* randomUuid,
					providerCustomerId: yield* randomUuid,
				};
				const purchaseEmails = () =>
					website.inbox.messages.filter(
						(msg) =>
							msg.subject === PurchaseCompleteEmail.subject("self_hosted") &&
							msg.text?.includes("Your key is"),
					);
				const initialEmails = purchaseEmails().length;
				expect(
					(yield* deliver(website.origin, { ...delivery, invalidSignature: true })).status,
				).toBe(401);
				expect((yield* website.customerFor(customerId)).proKeyHash).toBeNull();

				const renewalDelivery = {
					...delivery,
					plan: "yearly" as const,
					eventId: yield* randomUuid,
				};
				website.inbox.rejectNextDelivery();
				expect((yield* deliver(website.origin, delivery)).status).toBe(503);
				const { proKeyHash } = yield* website.customerFor(customerId);
				expect(proKeyHash).not.toBeNull();
				expect(purchaseEmails()).toHaveLength(initialEmails);
				expect((yield* deliver(website.origin, renewalDelivery)).status).toBe(200);
				expect((yield* deliver(website.origin, delivery)).status).toBe(200);
				expect((yield* website.customerFor(customerId)).proKeyHash).toBe(proKeyHash);
				expect(purchaseEmails()).toHaveLength(initialEmails + 1);
				expect(yield* website.purchasesFor(customerId)).toMatchObject([
					{ planType: "yearly", productType: "self_hosted" },
				]);
			}
			expect(website.unkey.requests).toHaveLength(0);
		}),
	);
});
