---
kind: fix
audience: admins
---

The database no longer keeps growing on its own. Titles nobody uses are removed on time, checking a title that has
nothing new writes almost nothing, and records of finished background work are deleted after about
a day. The first start after the upgrade clears old records, which can take a minute or two on a large
instance. PostgreSQL reuses the freed space; run `VACUUM FULL` during a quiet period if you want the disk space
back.
