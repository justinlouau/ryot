import { expect, test } from "bun:test";

import { submission } from "./feedback.server";

test("anonymous feedback accepts public article paths and rejects extra or private data", () => {
	const rating = {
		helpful: false,
		reason: "missing",
		page: "/getting-started/first-steps",
	} as const;
	expect(submission.parse({ ...rating, comment: " more examples " })).toEqual({
		...rating,
		comment: "more examples",
	});
	expect(submission.safeParse({ page: "/", helpful: true }).success).toBe(true);
	for (const invalid of [
		{ page: "//example.org" },
		{ page: "/a?email=personal" },
		{ page: "/a#token" },
		{ page: "/../x" },
		{ page: "/" + "a".repeat(200) },
		{ helpful: true },
		{ reason: "invalid" },
		{ comment: " " },
		{ comment: "x".repeat(1001) },
		{ email: "private" },
	]) {
		expect(submission.safeParse({ ...rating, ...invalid }).success).toBe(false);
	}
});
