import { repositoryUrl } from "@ryot-io/release-notes/release";
import { Schema } from "effect";

import { command } from "../ci/github/actions";
import { git, previousTag, publishTarget, repository, tagExists } from "./repository";

const pull = Schema.Struct({
	node_id: Schema.String,
	merged_at: Schema.NullOr(Schema.String),
	merge_commit_sha: Schema.NullOr(Schema.String),
});
const issue = Schema.Struct({
	title: Schema.String,
	state: Schema.String,
	number: Schema.Finite,
	stateReason: Schema.NullOr(Schema.String),
	repository: Schema.Struct({ nameWithOwner: Schema.String }),
	timelineItems: Schema.Struct({
		nodes: Schema.Array(
			Schema.Struct({
				closer: Schema.NullOr(
					Schema.Struct({
						id: Schema.optionalKey(Schema.String),
						oid: Schema.optionalKey(Schema.String),
					}),
				),
			}),
		),
	}),
});
const query = `query($pull: ID!, $endCursor: String) {
	node(id: $pull) {
		... on PullRequest {
			closingIssuesReferences(first: 100, after: $endCursor) {
				pageInfo { hasNextPage endCursor }
				nodes {
					number title repository { nameWithOwner } state stateReason
					timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) {
						nodes { ... on ClosedEvent { closer { ... on PullRequest { id } ... on Commit { oid } } } }
					}
				}
			}
		}
	}
}`;
const issuePage = Schema.Struct({
	data: Schema.Struct({
		node: Schema.Struct({ closingIssuesReferences: Schema.Struct({ nodes: Schema.Array(issue) }) }),
	}),
});
const comment = Schema.Struct({
	body: Schema.String,
	user: Schema.NullOr(Schema.Struct({ login: Schema.String })),
});

type Source = {
	post: (number: number, body: string) => void;
	pulls: (sha: string) => Iterable<typeof pull.Type>;
	issues: (id: string) => Iterable<typeof issue.Type>;
	comments: (number: number) => ReadonlyArray<typeof comment.Type>;
};

export function issueTarget(
	args: ReadonlyArray<string>,
	env: Readonly<Record<string, string | undefined>>,
	history: { tagExists: typeof tagExists; previousTag: typeof previousTag },
) {
	const { tag, tagged, publish } = publishTarget("issues.ts", args, env, history.tagExists);
	const previous = history.previousTag(tagged ? `${tag}^` : "HEAD", { stable: true });
	return { tag, publish, range: `${previous}..${tagged ? tag : "HEAD"}` };
}

export function releaseIssues(
	source: Source,
	commits: ReadonlySet<string>,
	{ tag, publish }: ReturnType<typeof issueTarget>,
) {
	const marker = `<!-- ryot-release:${tag} -->`;
	const body = `This was addressed in [Ryot ${tag}](${repositoryUrl}/releases/tag/${tag}).

If you still see this issue after upgrading, let us know.

${marker}`;
	const result = [];
	for (const [number, title] of addressedIssues(source, commits)) {
		const comments = source.comments(number);
		if (
			comments.some(
				(entry) => entry.user?.login === "github-actions[bot]" && entry.body.includes(marker),
			)
		) {
			continue;
		}
		if (publish) {
			source.post(number, body);
		}
		result.push(`#${number} ${title}`);
	}
	return result;
}

function pages<T>(schema: Schema.Schema<T>, ...args: string[]) {
	const result: unknown = JSON.parse(command("gh", "api", "--paginate", "--slurp", ...args));
	if (!Schema.is(Schema.Array(schema))(result)) {
		throw new Error("Unexpected GitHub response for " + args[0]);
	}
	return result;
}

function addressedIssues(source: Source, commits: ReadonlySet<string>) {
	const addressed = new Map<number, string>();
	for (const sha of commits) {
		for (const pr of source.pulls(sha)) {
			if (pr.merged_at === null || pr.merge_commit_sha !== sha) {
				continue;
			}
			for (const item of source.issues(pr.node_id)) {
				const closer = item.timelineItems.nodes[0]?.closer;
				if (
					item.repository.nameWithOwner.toLowerCase() !== repository ||
					item.state !== "CLOSED" ||
					item.stateReason !== "COMPLETED" ||
					(closer?.id !== pr.node_id && !commits.has(closer?.oid ?? ""))
				) {
					continue;
				}
				addressed.set(item.number, item.title);
			}
		}
	}
	return addressed;
}

const endpoint = (number: number) => `repos/${repository}/issues/${number}/comments`;

if (import.meta.main) {
	const target = issueTarget(Bun.argv.slice(2), process.env, { tagExists, previousTag });
	const commits = new Set(git("rev-list", target.range).split("\n").filter(Boolean));
	const source: Source = {
		post: (number, body) => command("gh", "api", endpoint(number), "-f", `body=${body}`),
		comments: (number) => pages(Schema.Array(comment), `${endpoint(number)}?per_page=100`).flat(),
		pulls: (sha) =>
			pages(Schema.Array(pull), `repos/${repository}/commits/${sha}/pulls?per_page=100`).flat(),
		issues: (id) =>
			pages(issuePage, "graphql", "-f", `query=${query}`, "-f", `pull=${id}`).flatMap(
				(page) => page.data.node.closingIssuesReferences.nodes,
			),
	};
	const notifications = releaseIssues(source, commits, target);
	console.log(`${target.range} — ${notifications.length} issue notifications for ${target.tag}`);
	for (const notification of notifications) {
		console.log(notification);
	}
}
