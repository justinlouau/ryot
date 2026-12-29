import { expect } from "bun:test";

import { docsOrigin, feedbackPath } from "@ryot-io/product-facts/feedback";
import { webRequest } from "@ryot-io/testing/web-request";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect } from "effect";

import { fromPromise } from "../../../app/server/effect.server";
import { openWebsiteBrowser } from "../support/browser";
import { startWebsite } from "../support/harness";
import { websiteTest } from "../support/test";

websiteTest((test) => {
	test.effect(
		"restricts docs submissions and keeps page totals after an admin reviews feedback",
		() =>
			Effect.gen(function* () {
				const site = yield* startWebsite();
				const endpoint = new URL(feedbackPath, site.origin);
				const admin = new URL("/admin/feedback", site.origin);
				const submit = (body: object, origin = docsOrigin) =>
					webRequest(endpoint, {
						method: "POST",
						body: stableStringify(body),
						headers: { Origin: origin, "Content-Type": "application/json" },
					});
				const rating = { helpful: true, page: "/media" };
				expect((yield* submit(rating, "https://elsewhere.example")).status).toBe(403);
				expect((yield* submit({ ...rating, email: "private" })).status).toBe(400);
				const accepted = yield* submit(rating);
				expect(accepted.status).toBe(204);
				expect(accepted.headers.get("Access-Control-Allow-Origin")).toBe(docsOrigin);
				expect(
					(yield* submit({
						page: "/media",
						helpful: false,
						reason: "missing",
						comment: "Missing examples",
					})).status,
				).toBe(204);
				expect(
					(yield* submit({
						helpful: false,
						page: "/fitness",
						reason: "broken",
						comment: "Link broken",
					})).status,
				).toBe(204);
				expect((yield* submit(rating)).status).toBe(204);
				expect((yield* submit(rating)).status).toBe(429);
				expect((yield* webRequest(admin, { method: "POST", redirect: "manual" })).status).toBe(302);
				const page = yield* openWebsiteBrowser();
				yield* fromPromise(() => page.goto(admin.href));
				yield* fromPromise(() =>
					page.getByLabel("Admin access token").fill("test-website-admin-key"),
				);
				yield* fromPromise(() => page.getByRole("button", { name: "Continue" }).click());
				yield* fromPromise(() => page.getByText("Missing examples").waitFor());
				yield* fromPromise(() => page.getByRole("link", { name: "/media" }).click());
				yield* fromPromise(() => page.getByText("Link broken").waitFor({ state: "hidden" }));
				yield* fromPromise(() => page.getByRole("button", { name: "Mark reviewed" }).click());
				yield* fromPromise(() => page.getByText("Missing examples").waitFor({ state: "hidden" }));
				yield* fromPromise(() => page.reload());
				expect(yield* fromPromise(() => page.getByRole("article").count())).toBe(0);
				yield* fromPromise(() => page.getByText("66.7%").waitFor());
			}),
	);
});
