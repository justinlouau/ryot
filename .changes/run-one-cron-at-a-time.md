---
kind: fix
audience: developers
---

A [plugin cron](https://docs.ryot.io/plugins/reference/data-contracts.html#crons) no longer waits for another
plugin's long run to finish. A cron runs once at a time: a slot that comes up while its earlier run is still
active is skipped.
