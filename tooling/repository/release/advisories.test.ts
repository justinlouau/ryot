import { test } from "bun:test";
import assert from "node:assert/strict";

import { releaseAdvisories } from "./advisories";

type Advisory = ReturnType<Parameters<typeof releaseAdvisories>[0]["read"]>;

const version = "1.2.3";
const product = (patched: string, range = "< 1.2.3", ecosystem = "other") => ({
	patched_versions: patched,
	vulnerable_functions: null,
	vulnerable_version_range: range,
	package: { ecosystem, name: "ryot" },
});
const draft = (...vulnerabilities: ReturnType<typeof product>[]) => ({
	state: "draft",
	vulnerabilities,
});
const ready = draft(product(version));

function run(advisories: Record<string, Advisory>, publish = true, ids = Object.keys(advisories)) {
	const updates: [string, Partial<Advisory>][] = [];
	const read = (id: string) => advisories[id] ?? ready;
	const source = {
		read,
		update: (id: string, body: Partial<Advisory>) => {
			updates.push([id, body]);
			return { ...read(id), ...body };
		},
	};
	return { updates, attempt: () => [...releaseAdvisories(source, ids, { publish, version })] };
}

test("one advisory that isn't ready keeps every advisory unpublished", () => {
	for (const [blocked, problem] of [
		[{ ...ready, state: "triage" }, /accept the report/],
		[{ ...ready, state: "closed" }, /closed/],
		[draft(), /affected product/],
		[draft(product(version, "= 1.2.2", "")), /ecosystem/],
		[draft(product(version, " ")), /affected versions/],
		[draft(product("1.2.2")), /names 1\.2\.3/],
		[draft(product(version), product("")), /patched version of every/],
	] as const) {
		const { updates, attempt } = run({ first: ready, second: blocked });
		assert.throws(attempt, problem);
		assert.deepEqual(updates, []);
	}
	assert.throws(run({}, true, ["first", "first"]).attempt, /one release note/);
});

test("publishing fills in a missing patched version, and a preview changes nothing", () => {
	const advisories = { ready, blank: draft(product("")), done: { ...ready, state: "published" } };
	const published = run(advisories);
	published.attempt();
	assert.deepEqual(published.updates, [
		["ready", { state: "published" }],
		["blank", { vulnerabilities: [product(version)] }],
		["blank", { state: "published" }],
	]);

	const preview = run(advisories, false);
	preview.attempt();
	assert.deepEqual(preview.updates, []);
});

test("an advisory fixed in several versions is left for the maintainer to publish", () => {
	const { updates, attempt } = run({ ready, several: draft(product(version), product("1.1.9")) });
	assert.deepEqual(
		attempt().map(({ id, manual }) => [id, manual]),
		[
			["ready", false],
			["several", true],
		],
	);
	assert.deepEqual(updates, [["ready", { state: "published" }]]);
});
