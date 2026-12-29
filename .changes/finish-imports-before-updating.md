---
kind: fix
audience: admins
action: before-upgrade
---

Updating from 11.0.0? Let running imports finish first. An import that is still running during this update can lose
the file you uploaded for it and stop. You can upload the file again, but most imports then add
[what they had already added](https://docs.ryot.io/importing/overview.html#before-you-import) a second time.
