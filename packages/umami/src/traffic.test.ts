import { expect, test } from "bun:test";

import { acquisition, campaign, marketingHost, referringOrigin } from "./traffic";

test("drops sign-in fields, search terms and free text from campaign URLs", () => {
	expect(
		campaign(
			"?email=user%40example.org&redirectTo=/me&utm_term=private&utm_source=reddit&utm_medium=social&utm_campaign=launch-1",
		),
	).toBe("utm_source=reddit&utm_medium=social&utm_campaign=launch-1");
	expect(campaign("?utm_source=a%40b.com&utm_medium=one+two&utm_campaign=https://secret")).toBe("");
});
test("attributes only known domains or tagged campaigns at checkout", () => {
	expect(referringOrigin("https://docs.ryot.io/a?token=secret#id")).toBe("https://docs.ryot.io");
	expect(acquisition("", "https://www.reddit.com/a")).toBe("utm_source=reddit-com");
	expect(acquisition("", "https://notreddit.com/a")).toBe("");
	expect(acquisition("?utm_source=launch", "https://www.reddit.com/a")).toBe("utm_source=launch");
	expect(referringOrigin("http://192.168.1.20/test")).toBe("");
	expect(referringOrigin("invalid")).toBe("");
});

test("only production marketing hosts can send website events", () => {
	expect(marketingHost("ryot.io")).toBe(true);
	expect(marketingHost("www.ryot.io")).toBe(true);
	expect(marketingHost("dev.ryot.io")).toBe(false);
	expect(referringOrigin("ftp://files.example.org/private")).toBe("");
});
