import { expect, test } from "bun:test";

import { findMutations } from "./mutations";

test("breaks conditions, operators, flags and steps but leaves types alone", () => {
	const source = `
type Kind = { done: true };
class A extends B { constructor() { super(); } }
function* run(a?: string) {
	if (isReady(a)) {
		yield* save(a ?? "x");
	}
	return a !== "b" ? { done: true } : a;
}`;
	const broken = findMutations("a.ts", source).map(({ end, line, text, start }) => [
		line,
		(source.slice(0, start) + text + source.slice(end)).split("\n")[line - 1]?.trim(),
	]);
	expect(broken).toEqual([
		[5, "if (!(isReady(a))) {"],
		[6, ";"],
		[6, 'yield* save(a && "x");'],
		[8, 'return a === "b" ? { done: true } : a;'],
		[8, 'return a !== "b" ? { done: false } : a;'],
	]);
});
