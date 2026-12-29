---
kind: feature
audience: developers
---

A provider's `details` can return up to about 40 MB of child entities, and a fold that much in `events` and
`rollups`. Ryot [runs `details` once for each part](https://docs.ryot.io/plugins/reference/package-layout.html#population-levels),
so return children in the same order every time. If your plugin calls `readFoldSubjects`, add the
[`loadIds`](https://docs.ryot.io/plugins/reference/execution.html#incremental-correctness) query before your next
build. `loadPage` now takes the event IDs to load, or `undefined` for all, as its second argument and the cursor
as its third, and must return each event's `id`.
