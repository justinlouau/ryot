---
kind: fix
audience: developers
---

`POST /entities/populate` now answers `409` with the reason `backlog-full` when too many provider requests are already waiting, instead of `500`. Try again later.
