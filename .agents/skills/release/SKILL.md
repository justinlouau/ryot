---
name: release
description: Prepares a Ryot release - moves the release-note fragments into releases/, reviews them as a set, writes the introduction, and opens the release pull request. Use when asked to cut, prepare, or ship a release. Never tags, merges, or publishes.
---

# Release

[Releasing](../../../tooling/repository/release/README.md) describes the mechanics and the release run. This skill is the judgment around them. Merging the release pull request tags the release and publishes it, so the maintainer's merge is the approval: never push tags, merge, or publish advisories yourself.

A release that fixes an unpublished vulnerability starts with the [`security-fix` skill](../security-fix/SKILL.md) instead. It has no public pull request before it ships.

## Steps

1. Branch from the latest `main`, or from the `release/v<major>[.<minor>]` branch for a fix to an older line. Run `bun run translations`, and if it lists anything, use the `translate` skill first; the pull request can't merge without it. Before moving any fragment, map each one to the pull request that added it with `git log --diff-filter=A --format='%h %s' -- .changes/<name>.md`.
2. Run `bun tooling/repository/release/prepare.ts`. Ask the maintainer before releasing a different version than it suggests, including a major release with only an introduction.
3. Review the fragments in `releases/<version>/` as a set, reading each one's pull request where it is unclear:
   - Merge fragments that describe one change people would see, keeping every credit. Keep one fragment per advisory. Feature pull requests leave this to you, so expect overlaps.
   - Delete a fragment for something added and removed within the release, and fold a fix for a feature first shipped in this release into that feature's fragment.
   - `breaking` only when an existing setup, data, or API stops working without the reader's action; otherwise `feature` or `fix`.
   - `audience`: `users` entries are the only ones the app shows, so configuration, deployment, and image changes belong to `admins`, and SDK, CLI, HTTP API, and MCP changes to `developers`.
   - Every step a reader must take has `action`, names the exact setting or command, and links the documentation page with its full URL.
   - The wording follows [`.changes/README.md`](../../../.changes/README.md).
   - An `advisory` that isn't published yet makes this a security release: unless the `security-fix` skill sent you here, switch to it before pushing anything.
4. Review the introduction in `_release.md` or add a short summary if needed. The app shows it to people who have already upgraded, so never tell them to upgrade. Fixes that need no action are left out there, so mention the few that matter to many people. Keep advance instructions in `before-upgrade` fragments so only GitHub and the docs show them. Use no headings and link with full URLs.
5. Run `bun tooling/repository/release/check.ts` and `bun tooling/repository/release/notes.ts v<version>`; fix the fragments until both succeed. Read those notes as someone deciding whether to upgrade. Then run `bun tooling/repository/release/notes.ts v<version> --app` and read it as someone who just did: every sentence must still make sense.
6. Run `bun tooling/repository/release/issues.ts v<version>` before committing. Review the issues against the changes that will ship. Include the list and any questionable closures in the handoff to the maintainer. Leave issue comments to the release workflow.
7. Commit as `release: v<version>`, open the pull request with the rendered notes as its body, and hand it to the maintainer with the `--app` preview.
8. For a release from a maintenance branch, after the maintainer reports it is out, open the pull request that brings it back to `main`, as step 4 of [Cutting a release](../../../tooling/repository/release/README.md#cutting-a-release) describes.

Pre-releases need none of this: tell the maintainer to push the `v<version>-<label>` tag.
