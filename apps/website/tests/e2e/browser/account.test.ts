import { expect } from "bun:test";

import { recipient } from "@ryot-io/umami/traffic";
import { Effect, Schema } from "effect";

import { fromPromise } from "../../../app/server/effect.server";
import { openWebsiteBrowser } from "../support/browser";
import { readLoginCode, signInThroughWebsite, startWebsite } from "../support/harness";
import { deliverPaddleEvent } from "../support/payments";
import { websiteTest } from "../support/test";

websiteTest((test) => {
	test.effect(
		"only public campaign fields leave the email sign-in page, even in request headers",
		() =>
			Effect.gen(function* () {
				const site = yield* startWebsite();
				const page = yield* openWebsiteBrowser();
				const origin = "https://ryot.io";
				const endpoint = recipient + "/api/send";
				yield* fromPromise(() =>
					page.route(origin + "/**", (route) =>
						route
							.fetch({ maxRedirects: 0, url: route.request().url().replace(origin, site.origin) })
							.then((response) => route.fulfill({ response })),
					),
				);
				yield* fromPromise(() =>
					page.route(endpoint, (route) =>
						route.fulfill({ json: {}, headers: { "Access-Control-Allow-Origin": "*" } }),
					),
				);
				const [view] = yield* fromPromise(() =>
					Promise.all([
						page.waitForRequest(endpoint),
						page.goto(
							origin +
								"/?email=secret%40example.com&redirectTo=/me&utm_source=launch&utm_term=secret",
						),
					]),
				);
				expect(view.headers().referer).toBeUndefined();
				expect(view.postData()).not.toContain("secret");
				expect(view.postDataJSON()).toMatchObject({ payload: { url: "/?utm_source=launch" } });
				const [click] = yield* fromPromise(() =>
					Promise.all([
						page.waitForRequest(
							(request) =>
								request.url() === endpoint && !!request.postData()?.includes("trial-clicked"),
						),
						page.locator(".hero").getByRole("link", { name: "Start free trial" }).click(),
					]),
				);
				expect(click.postData()).not.toContain("secret");
				expect(click.headers().referer).toBeUndefined();
				expect(click.postDataJSON()).toMatchObject({
					payload: { url: "/", data: { placement: "hero" } },
				});
			}),
	);

	test.effect("opens the privacy policy and deletion instructions without signing in", () =>
		Effect.gen(function* () {
			const website = yield* startWebsite();
			const page = yield* openWebsiteBrowser();
			yield* fromPromise(() => page.goto(website.origin));
			yield* fromPromise(() => page.getByRole("link", { name: "Privacy policy" }).click());
			yield* fromPromise(() => page.getByRole("link", { name: "Optional app statistics" }).click());
			yield* fromPromise(() => page.waitForURL("**#statistics"));
			yield* fromPromise(() =>
				page.getByRole("heading", { name: "Optional app statistics" }).waitFor(),
			);
			yield* fromPromise(() =>
				page.getByRole("link", { name: "request Cloud deletion online" }).click(),
			);
			yield* fromPromise(() => page.waitForURL("**/delete-account"));
			expect(yield* fromPromise(() => page.locator('script[src*="umami"]').count())).toBe(0);
		}),
	);

	test.effect("resumes Polar checkout after email sign-in and blocks access after sign-out", () =>
		Effect.gen(function* () {
			const website = yield* startWebsite({ polar: true });
			const page = yield* openWebsiteBrowser();
			const email = "login@ryot.test";
			yield* fromPromise(() =>
				page.route("https://checkout.example/**", (route) => route.fulfill({ body: "" })),
			);
			yield* fromPromise(() => page.goto(website.origin));
			yield* fromPromise(() =>
				page.getByRole("button", { exact: true, name: "Self-hosted" }).click(),
			);
			yield* fromPromise(() => page.getByRole("link", { name: "Choose yearly" }).click());
			const registration = page.locator("#start-here");
			yield* fromPromise(() => registration.getByLabel("Email", { exact: true }).fill(email));
			yield* fromPromise(() =>
				registration.getByRole("button", { name: "Email me a sign-in code" }).click(),
			);
			const code = yield* readLoginCode(website.inbox, email);
			const codeInput = registration.locator("input[name=otpCode]");
			const verify = registration.getByRole("button", { name: "Verify code" });
			yield* fromPromise(() => codeInput.fill(code === "000000" ? "111111" : "000000"));
			yield* fromPromise(() => verify.click());
			yield* fromPromise(() =>
				registration.getByRole("alert").getByText("Couldn't sign you in with that code.").waitFor(),
			);
			yield* fromPromise(() => codeInput.press("ControlOrMeta+a"));
			yield* fromPromise(() => codeInput.pressSequentially(code));
			yield* fromPromise(() => verify.click());
			yield* fromPromise(() => page.waitForURL("https://checkout.example/**"));
			expect(website.subscriptions.requests).toHaveLength(1);
			expect(website.subscriptions.requests[0].body).toHaveProperty(
				"products.0",
				"d24ac9e9-1eb3-4195-b5cd-fc67efd0e399",
			);
			yield* fromPromise(() => page.goBack());
			yield* fromPromise(() => page.waitForURL("**/me"));
			yield* fromPromise(() => page.getByRole("button", { name: "Sign out" }).click());
			yield* fromPromise(() => page.waitForURL("**/#start-here"));
			yield* fromPromise(() => page.goto(`${website.origin}/me`));
			yield* fromPromise(() => page.waitForURL("**/#start-here"));
		}),
	);

	test.effect("opens Paddle once for a signed-in choice and lets the customer change plans", () =>
		Effect.gen(function* () {
			const website = yield* startWebsite();
			const email = "purchase@ryot.test";
			const cookie = yield* signInThroughWebsite(website, email);
			const page = yield* openWebsiteBrowser();
			yield* fromPromise(() =>
				page
					.context()
					.addCookies([
						{
							name: "WebsiteAuth",
							url: website.origin,
							value: cookie.slice("WebsiteAuth=".length),
						},
					]),
			);
			yield* fromPromise(() => page.goto(website.origin));
			yield* fromPromise(() => page.getByRole("link", { name: "Choose monthly" }).click());
			const paddle = page.locator("body[data-paddle-checkout]");
			yield* fromPromise(() => paddle.waitFor());
			expect(page.url()).toBe(`${website.origin}/me`);
			expect(website.subscriptions.requests[0].body).toMatchObject({
				items: [{ price_id: "pri_01kzgt4b5zv0tg75f2e5ss8nrk" }],
			});
			yield* fromPromise(() => page.reload());
			yield* fromPromise(() =>
				page.getByRole("button", { exact: true, name: "Self-hosted" }).click(),
			);
			yield* fromPromise(() => page.getByRole("button", { name: "Choose lifetime" }).click());
			const checkoutData = yield* fromPromise(() => paddle.getAttribute("data-paddle-checkout"));
			expect(website.subscriptions.requests).toHaveLength(2);
			const checkout = yield* Schema.decodeUnknownEffect(
				Schema.fromJsonString(
					Schema.Struct({
						transactionId: Schema.String,
						customer: Schema.Struct({ email: Schema.String }),
					}),
				),
			)(checkoutData);
			expect(checkout.customer.email).toBe(email);
			const customerId = yield* website.customerIdFor(email);
			expect(website.subscriptions.requests.at(-1)).toMatchObject({
				path: "/transactions",
				body: {
					custom_data: { customerId },
					items: [{ quantity: 1, price_id: "pri_01kzgt9sztgq4jrd6sc408mbse" }],
				},
			});
			const paid = yield* deliverPaddleEvent(website.origin, {
				customerId,
				plan: "lifetime",
				orderId: checkout.transactionId,
				providerCustomerId: "purchase-paddle-customer",
			});
			expect(paid.status).toBe(200);
			yield* fromPromise(() => page.reload());
			yield* fromPromise(() => page.getByRole("heading", { name: "Self-hosted" }).waitFor());
			yield* fromPromise(() => page.getByText("Lifetime", { exact: true }).waitFor());
			yield* fromPromise(() => page.getByRole("heading", { name: "Pro key" }).waitFor());
			yield* fromPromise(() =>
				page.getByRole("button", { exact: true, name: "Ryot Cloud" }).waitFor(),
			);
			expect(
				yield* fromPromise(() => page.getByRole("button", { name: "Choose lifetime" }).count()),
			).toBe(0);
			return undefined;
		}),
	);
});
