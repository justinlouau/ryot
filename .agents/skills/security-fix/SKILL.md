---
name: security-fix
description: Handles a vulnerability in Ryot from the private report to the published advisory - confirms it, answers the reporter, fixes it out of public view, and prepares the patch release and its private fork. Use when a security advisory or vulnerability report arrives, when you find a vulnerability yourself, or when asked to fix, ship or publish one. Never merges the private pull request or publishes an advisory without the maintainer.
---

# Security fix

[Security releases](../../../tooling/repository/release/README.md#security-releases) explains the mechanics. This skill is the order to work in and who decides.

Until the maintainer merges the private pull request, the vulnerability is a secret. Keep it out of pushed branches, public pull requests, issues, commit messages, web searches and outside services, and never commit the fix or its release note on `main`.

The maintainer alone:

- approves every text, and every later change to it, before it goes to the reporter or onto the advisory
- merges the private pull request, which makes the fix public and starts the release

## Confirm and accept

1. Read the report with `gh api repos/IgnisDa/ryot/security-advisories/<id>`. Reproduce it on the newest release and on `main`, and check whether v10 has it too. Look for the same mistake elsewhere, and fix the cause rather than the reported path. For one you found yourself, skip what concerns the reporter, and create the draft in step 4 with `POST repos/IgnisDa/ryot/security-advisories`.
2. Tell the maintainer whether it is valid, what an attacker needs, which versions are affected, and how you would fix it. Agree on this before changing anything.
3. Draft the reply to the reporter and the advisory text, and get both approved. The reply confirms the report, gives the plan, and asks which name to credit, if any, and whether they requested a CVE elsewhere. The text is a summary and a description with **Impact**, **Resolution** and **Credit**, like the published advisories, without reproduction steps or code. Resolution names anything people must do after upgrading.
4. Send them: `POST …/<id>/comments` for the reply, then `PATCH …/<id>` with `state: draft`, the summary and description, and one product per fixed release line. Each product has package `ryot` with ecosystem `other`, the exact affected range, and the patched version. The affected range names only versions that have the flaw.
5. Once the reporter confirms there is no CVE or pending request, or the maintainer decides not to wait for the answer, request one with `POST …/<id>/cve`. The release doesn't wait for GitHub to assign it.

## Fix and prepare

6. Work in a separate worktree, on a local branch from the newest stable tag, or from its `release/v<major>.<minor>` branch if that has newer commits. Keep the change to the fix, its tests, its documentation and its translations. Add one fragment per advisory, naming the advisory, and the reporter in `credits` unless they asked not to be named.
7. Private forks have no CI, so test here what a pull request would: `check`, `test`, `test:integration` and the affected e2e files, `bun run mutate` on the changed rules, and the report's own steps, which must now fail while normal use still works.
8. Stage the changed English catalogs, then translate what `bun run translations` lists until it lists nothing. Nothing checks translations after the merge.
9. Follow steps 2 to 5 of the [`release` skill](../release/SKILL.md) for this patch version, leaving the `--app` preview to step 10, and commit as `release: v<version>`. Then repeat `bun run check` and build the docs and the server, which read the notes.
10. Preview the advisories and the in-app notes from a second, throwaway worktree of the latest `main`: copy your `releases/<version>/` into it and run `bun tooling/repository/release/advisories.ts v<version>` and `bun tooling/repository/release/notes.ts v<version> --app` there. Never run these two commands from your own branch: an older `advisories.ts` publishes at once, and an older `notes.ts` ignores `--app`. Correct the states, products and versions it reports until it passes, and note whether it will publish the advisories or leave them to the maintainer.

## Hand over

11. Show the maintainer the diff, the test results, both previews of the notes and the advisory check. Once they agree:
    - Set the date in `_release.md` to the day the release will ship and amend the release commit.
    - Push the release branch if GitHub doesn't have it: `git push origin 'v<newest>^{commit}:refs/heads/release/v<major>.<minor>'`. It holds only released code.
    - Create one private fork, on the most severe advisory, with `POST …/<id>/forks`. It can take five minutes to appear. Reporters can read the fork of their advisory, so put fixes for different reporters' advisories in one release only if the maintainer agrees that they may see each other's.
    - Push your branch to that fork only: `git push https://github.com/<fork>.git HEAD:refs/heads/<branch>`, where `<fork>` is `.private_fork.full_name` of the advisory.
    - Open the pull request there: `gh pr create --repo <fork> --base release/v<major>.<minor> --head <branch>`. Without `--repo` it would be public. Check that the URL is in the fork, and that this is its only open pull request, with the right base and diff.
12. Ask the maintainer to merge it from the advisory page when they can watch the release, with no other `Main Publication` run active. If that moves to another day, first amend the date in `_release.md` and force-push the branch to the fork. Until step 15 is done, nothing else merges to `main`.

## After the merge

13. Watch `Release Tag` and then `Main Publication`. If anything fails, follow [Recovering a security release](../../../tooling/repository/release/README.md#recovering-a-security-release).
14. Read each advisory back: published, with the right versions and credit. Check that the images, npm packages and GitHub release are out.
15. Once the release is live, bring the fix to `main`: fetch, and on a new branch from `origin/main` run `git merge v<version>`, resolve conflicts there, and open an ordinary pull request. The maintainer merges it with a merge commit, not a squash. Afterwards, fetch and confirm that `git merge-base --is-ancestor v<version> origin/main` succeeds and the `develop` build is newer than the release.
16. Delete the local worktrees. Report anything in this skill that was wrong or missing.

## Other cases

- **Several release lines**: prepare one branch and one version for each, and one pull request per release branch in the same fork; they merge together. List every line as a product. The advisory stays a draft, and the maintainer publishes it once every version is out. Merge only the newest line's tag into `main`; for an older line, copy its `releases/<version>/` directory there.
- **v10**: `release/v10` has its own older workflow. The maintainer tags its releases and publishes their advisories by hand.
- **Shipping from `main`**: only when the maintainer asks for it. The same steps apply with `main` as the base of the private pull request, the release takes every change on `main` with it, and step 15 falls away.
