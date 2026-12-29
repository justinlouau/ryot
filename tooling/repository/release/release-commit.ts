import { git, parseNameStatus, releasePath } from "./release-note";

export const releaseCommitTag = (
	changes: ReturnType<typeof parseNameStatus>,
	head: string,
	taggedCommit: (tag: string) => string | undefined,
) =>
	changes
		.filter(({ path, status }) => status === "A" && releasePath.test(path))
		.map(({ path }) => `v${path.split("/")[1]}`)
		.find((tag) => [head, undefined].includes(taggedCommit(tag)));

const commit = (revision: string) => {
	const result = Bun.spawnSync(["git", "rev-parse", "--quiet", "--verify", `${revision}^{commit}`]);
	return result.success ? result.stdout.toString().trim() : undefined;
};

if (import.meta.main) {
	const before = commit(process.argv[2] ?? "");
	const head = git("rev-parse", "HEAD").trim();
	const tag =
		before === undefined
			? undefined
			: releaseCommitTag(
					parseNameStatus(git("diff", "--name-status", "--no-renames", before, head)),
					head,
					(name) => commit(`refs/tags/${name}`),
				);
	console.log(`release-tag=${tag ?? ""}`);
}
