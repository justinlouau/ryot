---
kind: fix
audience: admins
---

Ryot now starts when the host's Linux kernel has Landlock disabled at boot, as on some Proxmox VE hosts,
instead of stopping. It logs a warning, because plugins then have one layer of isolation instead of two.
See the [plugin runtime requirements](https://docs.ryot.io/self-hosting/deployment#plugin-runtime-requirements).
