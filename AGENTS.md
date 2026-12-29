# Ryot Change Guidelines

Before editing in a directory, read every `AGENTS.md` between it and the repository root. READMEs own architecture, protocols and runbooks; [`ARCHITECTURE.md`](ARCHITECTURE.md) maps each workspace to its responsibility. Keep `AGENTS.md` files to stable rules the code and checks don't show; children don't repeat parents.

## Approach

- Ryot is greenfield: breaking changes and large refactors are fine. Fix the cause with the best long-term design, never a workaround, and remove what it replaces. Leave no compatibility paths, aliases or obsolete APIs. Legacy exceptions in child `AGENTS.md` files are exempt.
- Stay within the requested scope, and ask before widening it. Add no unrequested functionality or speculative abstractions.
- Keep one implementation of each rule: extend or lift existing code into the package or plugin that owns it instead of copying it.
- Ask before adding type-checker bypass casts or lint suppressions. The documented `asyncFunction` exemption is the only standing exception.
- Default to no comments. Write no doc comment on a declaration whose name or signature already states it; outside published SDK packages, explain only non-obvious constraints the code cannot express (units, ordering, null semantics, locking, external limits, or the failure prevented) and remove redundant or stale comments when editing.

## Boundaries

- Kernel code, sandbox code and shared wire schemas stay product-agnostic, including copy and fixtures. Plugins supply domain vocabulary and behavior; the kernel never branches on their IDs or slugs.
- Plugins reach environment-neutral code only through Plugin Kit, which the SDKs never re-export, and native capabilities, haptics and safe areas only through the SDKs. Their layouts use the bridged `compact` value, not iframe media queries or `env()`.
- Plugin-facing contract changes update the authoring docs in `apps/docs/src/content/docs/plugins`.
- User-facing text crosses HTTP, the iframe bridge, sandbox host calls and the database only as a `Message`, rendered at the edge; boundary errors carry `reason: Message`. Release notes are the one exception.
- A vulnerability that isn't public yet stays out of pushed branches, public pull requests, issues, and release notes on `main`. Handle one with `.agents/skills/security-fix`, whether it was reported or you found it.
- A manifest's recorded Ryot release is the only compatibility marker in plugin archives. Leave artifact, backup, protocol, compiler and API version constants unchanged, and don't name code after versions.

## Code

- Application-owned asynchronous work uses Effect. Platform and framework boundaries use async/await, including the wrapper around model-written `execute` code.
- Resolve dependencies in service constructors and feature-owned Layers; boot Layers only compose features.
- Import from defining modules. Re-export only at aggregation points declared in child `AGENTS.md` files.
- Derive types from Effect Schema and existing types. Query through `@ryot-io/ryotql` and named recipes, which own their result schemas and decoders; consumers never parse generic `RowItem` values.
- Key rolling queries by stable selections; compute moving timestamps from the supplied clock during execution.
- Paginate with the shared SDK primitives; load-more indicators follow `isFetchingNextPage`, never `isFetching`.

## Interface

- Read the [copy and UI guide](apps/docs/src/content/docs/plugins/authoring/copy-and-ui.md) before changing any text or screen. Text describes the person's task, never the machinery.
- Build kernel client and plugin UI from UI SDK primitives, theme tokens and `AppIcon` sizes.
- Compose text with ICU arguments or locale formatters, never string joins. Change only the English catalog; `.agents/skills/translate` updates the other languages before a release.

## Tests

- Each test catches a distinct, realistic regression; extend existing coverage first. Don't test configuration, static copy, styling, library behavior or types.
- Inject Effect Layers, TestClock and plain recording functions instead of mocks, spies or fake timers.
- DOM tests are `*.test.tsx`, others `*.test.ts`. Tests that need the database or sandbox sidecar are `*.integration.test.ts`, run only by `test:integration`.
- After changing code that stores, restores, imports or restricts data, run `bun run mutate` on the changed lines and test every missed break that would lose data or skip a rule.

## Workflow

1. While working, get `check` and then `test` passing for affected packages with root-level `bun turbo run <task> --filter=<package>`. Pass no extra arguments and don't force reruns, so results stay cached. Test suites wait for each other across worktrees, so a quiet run may only be waiting. `check` only verifies; `fix` formats.
2. If a review is requested, reviewers only read and report. Address the findings once, without another round.
3. Add a release-note fragment for changes people running or building on Ryot would notice, following [`.changes/README.md`](.changes/README.md). Otherwise the pull request carries the `no-release-note` label.
4. When people can see or use the change in the app, try it with `.agents/skills/verify` and show the screenshots.
5. After a code change is complete, run `.agents/skills/codebase-cleanup` in the main session.
6. Finish with `bun run check`, then the affected packages' tests and only the affected e2e files, never the whole suite. Report the results.

Re-run a failed CI job once, and only when its log shows a timeout and no assertion failure; report the re-run and investigate every other failure.
