# Releasing

Release notes are assembled from the fragments pull requests add to `.changes/` (see its
[README](../../../.changes/README.md)). Every release, patch releases included, gets its own GitHub
release with its own notes. Agents cut releases with the
[`release` skill](../../../.agents/skills/release/SKILL.md).

## Cutting a release

1. On a branch from `main`, or from a `release/v<major>[.<minor>]` maintenance branch, run
   `bun tooling/repository/release/prepare.ts`. It suggests the next version from the previous release tag and the
   fragments (`breaking` needs a major release, `feature` a minor one, anything else a patch), or
   takes the version as its argument, which a release with only an introduction, such as a
   rewrite's major release, needs. It moves every fragment into `releases/<version>/`, writes
   `_release.md` with today's date and the text of `.changes/introductions/<version>.md` if present,
   and stages both folders. It removes only the matching draft. Drafts don't affect the version bump.
2. Combine and reword the fragments as a set, which feature pull requests don't do, and review the
   introduction in `_release.md`. Keep advance instructions in `before-upgrade` fragments. Preview
   the GitHub notes with `bun tooling/repository/release/notes.ts v<version>`, and what the app shows
   after upgrading with `--app` added.
   With `gh` signed in, run `bun tooling/repository/release/issues.ts v<version>` to review the
   issues that will receive a release comment. Reopen any that still need work.
3. Commit and open a pull request. PR Validation fails while `bun run translations check` finds text
   to translate, and the `Release Tag` workflow checks the notes. Merging it is the approval. On the
   merged commit, the workflow tags `v<version>`, which starts the release run.
4. Bring a release from a maintenance branch back to `main` once it is out. If it is the newest
   release, merge its tag in a pull request, and merge that with a merge commit: a squash loses the
   tag, and `develop` builds would keep a version older than the release. For an older line, make sure
   `main` has its fixes and add only its `releases/<version>/` directory. The docs changelog page is
   generated from `releases/` on the newest release, so it lists only what `main` has.

Pre-release tags such as `v11.1.0-beta.1` need no preparation, and an administrator pushes them by
hand. Their notes list the fragments still in `.changes/`, which stay there for the stable release.

## Tagging and advisories

`release-tag.yml` runs `untagged.ts`, which finds the one directory in `releases/` without a tag;
more than one fails the run. It checks that release with `notes.ts` and, on a push to `main` or a
maintenance branch, creates the tag with the `RELEASE_TOKEN` secret. The **Release Tags** ruleset
lets only administrators create `v*` tags, and tags the workflow's own token creates start no
workflows, so the secret is a fine-grained personal access token of an administrator for this
repository with **Contents** and **Repository security advisories** read and write access.

After the GitHub release exists, `publish-advisories` runs `advisories.ts` with `--publish`, which
publishes every `advisory` in the release's fragments. Without `--publish` the script only reads
GitHub and prints what it would do; it needs `gh` signed in as someone who can see the drafts.

Both modes first check every advisory, and change none while one has a problem. Each must be a draft
or already published, have one release note, and list its products with an ecosystem, an affected
range, and this release as a patched version. A single product may leave its patched version empty;
the script fills it in. An advisory that also names another patched version is fixed on several
release lines. It stays a draft with a warning, because publishing it would announce a fix that may
not be out yet, and the maintainer publishes it once every version is.

## Security releases

A fix for an unpublished vulnerability ships as a patch release from a `release/v<major>.<minor>`
branch cut at the newest stable tag, so people get it without unrelated changes. The
[`security-fix` skill](../../../.agents/skills/security-fix/SKILL.md) has the steps. Only the newest
minor release gets fixes by default; [`SECURITY.md`](../../../SECURITY.md) states what is supported.

The fix and the prepared release go into one pull request in the advisory's
[temporary private fork](https://docs.github.com/en/code-security/tutorials/fix-reported-vulnerabilities/collaborate-in-a-fork).
There, GitHub runs no workflows and applies no branch rules, and merges every open pull request of
the advisory at once. Publishing the advisory deletes the fork.

The merge makes the fix public. It adds `releases/<version>/` to the maintenance branch, so it also
starts the tag, the release run and then the advisories. A release run takes about 35 minutes, and
runs wait for each other, so an active run on `main` delays the fix.

The tag's run uses the workflows and scripts of the tagged commit, not those on `main`. An older
`advisories.ts` that doesn't know `--publish` publishes at once whatever its arguments: never run one
by hand. Run the preview from `main` instead. When such a branch is one of several being fixed, leave
`advisory` out of its notes, so its run can't publish before the other versions are out.

### Recovering a security release

The fix is public by now, so the aim is a usable release soon. Keep the advisories unpublished until
one exists. If that takes long, or the flaw is being exploited, publish them with what people can do
meanwhile.

- **GitHub won't merge the private pull request into the maintenance branch**: close it. The
  maintainer checks that the branch hasn't moved and pushes the same commits to it, never forced.
- **No tag was created**: fix the cause. The maintainer creates the tag on the merged commit.
- **The run failed on a timeout, with no failed assertion**: rerun it once.
- **The release has a real defect, and nothing usable is out**: leave the tag where it is. On the
  maintenance branch, fix it and rename `releases/<version>/` to the next patch version, with a new
  date. Change the patched version on the advisories first.
- **Some of it is out**: list what is, then repair the rest without changing the version.
- **Only the advisories failed**: read each one back, because some may be published. The maintainer
  publishes a remaining draft on GitHub once every patched version it names is out.

## Issue notifications

Link the issue on the pull request that fixes it, for example with `Fixes #123` in the description.
The preview looks at commits since the previous stable tag on the release branch, through the
requested tag if it exists or through `HEAD` otherwise. It only reads GitHub.

After a stable GitHub release is published, `notify-issues` runs `issues.ts` with `--publish`
on the tagged commit. It looks up merged pull requests and their closing references on GitHub.
Only Ryot issues still closed as completed by that pull request or a commit in the release qualify.
An ordinary mention or a manual closure doesn't qualify. The job uses the workflow's
`GITHUB_TOKEN` to post a link to the release. If it fails, rerun the job. It skips issues
where GitHub Actions already posted the marker for that tag.

## What the release run checks and publishes

`prepare-release-artifacts` in `.github/workflows/main.yml` runs `notes.ts` for the tag before anything
is published. For a stable tag it fails when `.changes/` still has fragments, when
`releases/<version>/` is missing or invalid, or when the version is not the next major, minor, or
patch release after the previous release tag reachable from the tagged commit, or is smaller than
the fragments need. The rendered notes, followed by a link to the full diff, become the GitHub
release body, with wrapped lines joined because GitHub shows a release's line breaks as written.

`channel.ts` decides which moving pointers the release may update, so a fix for an older line never
moves them backwards:

| Pointer                                            | Moves when the tag is                                           |
| -------------------------------------------------- | --------------------------------------------------------------- |
| Docker `latest`, GitHub's latest release, the docs | the highest stable version                                      |
| Docker `v<major>`                                  | the highest stable version of its major                         |
| Docker `v<major>.<minor>`, the full version tag    | any stable version                                              |
| npm `latest`                                       | the highest stable version; otherwise `release-<major>.<minor>` |
| npm `next`                                         | a pre-release                                                   |

The Helm chart is published for every release at its version.

The push to `main` that adds a release publishes nothing itself. `release-commit.ts` leaves it to the
run of its tag, which validates and publishes the same commit, so `develop` moves with the next push.
Bringing a maintenance release back to `main` publishes `develop` as usual, because its tag is on
another commit.

`bun run check` validates every fragment and introduction in `.changes/` and every release in `releases/`.

The server image bundles the introduction and the `users` entries, without those marked
`before-upgrade` and without fixes that need no action. A release left with neither isn't shown.
The "What's new" dialog shows the releases above the last version the account saw. A new account
starts at the newest release its server has notes for, and one brought over from v10 at none. The
date in `_release.md` is only displayed. **Settings → What's new** lists every release with in-app
notes.
