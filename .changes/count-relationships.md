---
kind: feature
audience: developers
---

RyotQL's new `relationshipCount` table holds how many relationships of each schema an entity is the source of, so
plugins can sort by it without reading them. An ungrouped `count` can also set a `limit` to stop early. See
[querying data](https://docs.ryot.io/plugins/reference/queries).
