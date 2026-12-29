---
kind: feature
audience: developers
---

Entity schemas can list properties that only say when a source last confirmed the data in
[`freshnessProperties`](https://docs.ryot.io/plugins/reference/data-contracts.html#freshness). A write that
changes nothing else stores the new date without running hooks or folds, or changing `updatedAt`.
