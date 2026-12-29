---
title: Contributing
description: Set up a Ryot development environment, validate your changes, and submit a pull request.
sidebar:
  order: 2
---

:::note
Read the `AGENTS.md` files that apply to the code you change before you start. They contain the
project's editing rules.
:::

## Prerequisites

- [Bun](https://bun.sh) at the version pinned by `packageManager` in the root `package.json`
- Git
- [Rustup](https://rustup.rs) and a C/C++ toolchain for the sandbox. Install the channel pinned in
  `kernel/sandbox/native/rust-toolchain.toml` with the default profile, including rustfmt and Clippy.
- [Docker](https://www.docker.com) with Docker Compose
- [Node.js](https://nodejs.org) 24 or newer, only to build the iOS and Android apps or publish the plugin packages

## Set up a development environment

Run these commands from the repository root with Docker running.

```bash
bun install --frozen-lockfile
bun dev
```

The command checks the prerequisites, starts PostgreSQL and object storage, and prints the address
when Ryot is ready: `http://localhost:3005` in the main checkout. The first start builds everything
and takes a few minutes. The server builds the shipped plugins and rebuilds them when you change
them. Use `bun dev:docs`, `bun dev:website` or `bun dev:emails` to run a separate preview.

You need no configuration file. To set provider keys or replace a default, create `apps/server/.env`
in the main checkout. Run `bun run doctor` to check the prerequisites on their own.

Use `bun services:down` to stop the containers and keep their data. The default ports are 5432 for
PostgreSQL and 9000 and 9001 for RustFS.

### Work on several changes at once

Each [Git worktree](https://git-scm.com/docs/git-worktree) runs its own copy of Ryot, so you can run
several side by side:

```bash
git worktree add ../ryot-my-change
cd ../ryot-my-change
bun install --frozen-lockfile
bun dev
```

A worktree gets its own ports, database and storage bucket, and starts with a sample library. Its
address, database and sign-in details are in `tmp/dev.json`. It uses the admin token and the provider
and assistant keys from the main checkout's `apps/server/.env`, ignores the rest of that file and sends no
notifications.

| Command               | What it does                                                                 |
| --------------------- | ---------------------------------------------------------------------------- |
| `bun dev --copy-data` | Fills a new worktree with the main checkout's data instead of the sample one |
| `bun run dev:reset`   | Deletes this worktree's data. The next `bun dev` starts fresh                |
| `bun run dev:clean`   | Deletes the data of worktrees you have removed                               |

:::caution
Copied data includes connected integrations, and the worktree runs them too.
:::

### Optional: traces and metrics

Start the observability services and point the server at the collector:

```bash
docker compose -f infrastructure/development/docker-compose.yml --profile observability up -d
```

Then add `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` to `apps/server/.env` in the main
checkout. Leave that setting out when the collector is not running.

## Validate your changes

Use a Turbo filter for the workspace you are editing. For example, to check the client and
then run its unit tests, use these commands from the root.

```bash
bun turbo run check --filter=@ryot-io/kernel-client
bun turbo run test --filter=@ryot-io/kernel-client
```

Use `bun run fix` to apply lint fixes and formatting. Turbo prepares the required generated
sources for workspace commands. Run `bun run generate` to refresh them separately.

Before submitting, run `bun run check`, then rerun the tests for affected workspaces as
described in the root `AGENTS.md`. The full check includes repository-wide rules such as
message references, package metadata and import boundaries. Run `bun run check:repo` to
check those rules on their own.

## Pull requests

Every pull request is checked automatically: CI builds the Linux image and runs the tests for the
parts of the repository your change touches. A maintainer can publish a preview image of your pull
request once these checks pass.

If your change is something people using, running or building on Ryot would notice, add a
release-note fragment as described in
[`.changes/README.md`](https://github.com/ignisda/ryot/blob/main/.changes/README.md). It becomes
part of the [changelog](/changelog). A maintainer labels the other pull requests `no-release-note`.

## Contributor License Agreement

External contributors must sign the
[Ryot Individual Contributor License Agreement](https://github.com/IgnisDa/ryot/blob/main/CLA.md)
before a pull request can be merged. CLA Assistant asks for an electronic signature on the pull
request.

Only submit work that you have the right to contribute. If an employer or someone else may own
rights in your contribution, get their permission first, and identify any third-party material and
its license in the pull request.
