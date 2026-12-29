---
name: verify
description: Runs Ryot and tries a change in a real browser, the way a person would, then reports each requirement with a screenshot. Use before calling any change to a screen, flow, import or integration done, when asked to verify, try or screenshot something, and to reproduce a reported bug.
---

# Verify

Tests show that code does what its author expected. This shows that the person gets what they asked for. Judge what the app does, never what the code says it should do.

## 1. List what must be true

Write three to seven checks from the request, before looking at the implementation again. Each one names an action and what the person then sees. Include:

- the main path, and that the result is still there after a reload
- one case that is empty, invalid or interrupted
- one neighbouring feature the change could have broken

For a bug, reproduce it first. Without a reproduction you cannot show that it is fixed.

## 2. Start Ryot

Work in a Git worktree: it has its own sample data. The main checkout holds the maintainer's own data, so only look there and change nothing.

Run `bun dev` in the background and wait for `Ryot is ready` in its output. The first start in a worktree builds everything and takes a few minutes; later starts take seconds. `tmp/dev.json` then has the address and the sample account. The server restarts when its code or a plugin changes, and pages fail to load until it is back.

If a check needs data the sample library lacks, create it through the app. Use `bun dev --copy-data` only when the maintainer asks for it.

## 3. Try it

`bun browser <command>` keeps one browser open per worktree between commands.

```bash
bun browser open <frontendUrl>
bun browser wait --text "Email address"
bun browser snapshot -i                 # everything a person can use, with a ref for each
bun browser fill @e10 <email>
bun browser fill @e11 <password>
bun browser press Enter
bun browser snapshot                    # adds the plain text, such as messages and errors
bun browser click @e12
bun browser screenshot tmp/browser/<check>.png
bun browser set viewport 390 844
bun browser set media dark
bun browser console                     # and `errors` for uncaught ones
bun browser network requests --status 400-599 # requests the server answered with an error
```

A new account asks to turn on Media and Fitness: choose Allow. `bun browser --help` lists every command. If Chrome is missing, run `bun browser install` once.

- Commands act at once instead of waiting for the page. After opening a page or following a link, `wait --text` for something on it, then take a new snapshot: old refs stop working.
- Plugin screens are inside a frame. Snapshots include them and their refs work directly, but `wait --text` sees only the current frame: run `bun browser frame iframe` first and `bun browser frame main` afterwards.
- Go through the checks by clicking and typing, not by opening addresses a person would not know.
- For a screen you changed, look at a wide window, a 390-pixel one and the dark theme.
- Open every screenshot you take. Look for cut-off text, overlaps, missing images and wrong wording, not only for the element you expected.
- Read the console errors and failed requests at the end.

When a check fails, fix the cause, then repeat every check the fix could affect.

## 4. Report

Give one line per check: what you did, what happened, and pass, fail or not tried, with its screenshot. Name what this cannot show, such as the iOS and Android apps or a provider without a key. Never report a check as passed because of a test or because the code looks right.

Close the browser with `bun browser close` and stop the `bun dev` you started.
