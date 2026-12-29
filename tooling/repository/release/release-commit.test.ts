import { test } from "bun:test";
import assert from "node:assert/strict";

import { releaseCommitTag } from "./release-commit";

const added = [
	{ status: "M", path: "kernel/backend/src/index.ts" },
	{ status: "A", path: "releases/1.2.3/_release.md" },
];
const find = (tagged?: string, changes = added) => releaseCommitTag(changes, "head", () => tagged);

test("a release commit belongs to its tag's run before and after the tag exists", () => {
	assert.equal(find(), "v1.2.3");
	assert.equal(find("head"), "v1.2.3");
});

test("bringing back a maintenance release and later pushes publish from main", () => {
	assert.equal(find("maintenance"), undefined);
	assert.equal(find(undefined, [{ status: "M", path: "releases/1.2.3/_release.md" }]), undefined);
	assert.equal(find(undefined, [{ status: "A", path: "docs/index.md" }]), undefined);
});
