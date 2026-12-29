import { test } from "bun:test";
import assert from "node:assert/strict";

import { issueTarget, releaseIssues } from "./issues";

const pull = { node_id: "pull", merge_commit_sha: "squash", merged_at: "2026-12-27T17:19:06Z" };
const issue = {
	number: 1,
	state: "CLOSED",
	stateReason: "COMPLETED",
	title: "Import stops early",
	repository: { nameWithOwner: "IgnisDa/ryot" },
	timelineItems: { nodes: [{ closer: { id: pull.node_id } }] },
};
const commits = new Set(["squash"]);
const tag = "v1.2.3";
const env = { GITHUB_REF: `refs/tags/${tag}`, GITHUB_REPOSITORY: "IgnisDa/ryot" };
const history = {
	tagExists: (name: string) => name === tag,
	previousTag: (ref: string, { stable }: { stable: boolean }) => {
		if (!stable) {
			return "v1.2.3-beta.1";
		}
		return ref === `${tag}^` ? "v1.2.2" : "v1.2.3";
	},
};
const args = [tag, "--publish"];
const release = issueTarget(args, env, history);

test("preview follows HEAD until tagged and then compares with the previous stable release", () => {
	assert.equal(issueTarget(["v1.2.4"], {}, history).range, "v1.2.3..HEAD");
	assert.equal(issueTarget([tag], {}, history).range, "v1.2.2..v1.2.3");
});

test("publication requires the same stable tag in this repository and the workflow", () => {
	assert.throws(() => issueTarget(args, env, { ...history, tagExists: () => false }));
	assert.throws(() => issueTarget(args, { ...env, GITHUB_REF: "refs/heads/main" }, history));
	assert.throws(() => issueTarget(args, { ...env, GITHUB_REPOSITORY: "fork/ryot" }, history));
	for (const invalid of [[`${tag}-beta.1`], ["1.2.3"], [tag, "publish"], [...args, "extra"]]) {
		assert.throws(() => issueTarget(invalid, env, history));
	}
});

test("only completed issues whose latest closure belongs to the release qualify", () => {
	const posted: number[] = [];
	releaseIssues(
		{
			comments: () => [],
			pulls: () => [pull],
			post: (number) => posted.push(number),
			issues: () => [
				issue,
				{ ...issue, number: 2, state: "OPEN", stateReason: "REOPENED" },
				{ ...issue, number: 3, stateReason: "NOT_PLANNED" },
				{ ...issue, number: 4, repository: { nameWithOwner: "another/ryot" } },
				{ ...issue, number: 5, timelineItems: { nodes: [{ closer: null }] } },
				{ ...issue, number: 6, timelineItems: { nodes: [{ closer: { id: "another pull" } }] } },
				{ ...issue, number: 7, timelineItems: { nodes: [{ closer: { oid: "squash" } }] } },
				{ ...issue, number: 8, timelineItems: { nodes: [{ closer: { oid: "older" } }] } },
			],
		},
		commits,
		release,
	);
	assert.deepEqual(posted, [1, 7]);
});

test("preview ignores associated PRs that did not merge in the release", () => {
	const preview = releaseIssues(
		{
			comments: () => [],
			issues: () => [issue],
			post: () => assert.fail(),
			pulls: () => [
				{ ...pull, merged_at: null },
				{ ...pull, merge_commit_sha: "other branch" },
			],
		},
		commits,
		issueTarget([tag], env, history),
	);
	assert.deepEqual(preview, []);
});

test("retry after a partial publication skips only that tag's own bot comments", () => {
	const comments = new Map<number, ReturnType<Parameters<typeof releaseIssues>[0]["comments"]>>();
	const posted: number[] = [];
	const source = {
		pulls: () => [pull],
		issues: () => [issue, { ...issue, number: 2 }, issue],
		comments: (number: number) => comments.get(number) ?? [],
		post: (number: number, body: string) => {
			if (number === 2 && !comments.has(number)) {
				comments.set(number, [{ body, user: { login: "contributor" } }]);
				throw new Error("Interrupted");
			}
			assert.ok(body.includes(`/releases/tag/${tag}`));
			posted.push(number);
			comments.set(number, [{ body, user: { login: "github-actions[bot]" } }]);
		},
	};
	assert.equal(releaseIssues(source, commits, issueTarget([tag], env, history)).length, 2);
	assert.deepEqual(posted, []);
	assert.throws(() => releaseIssues(source, commits, release), /Interrupted/);
	releaseIssues(source, commits, release);
	assert.deepEqual(posted, [1, 2]);
	assert.equal(releaseIssues(source, commits, issueTarget(["v1.2.4"], {}, history)).length, 2);
});
