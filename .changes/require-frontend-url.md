---
kind: fix
audience: admins
action: before-upgrade
---

Set [`FRONTEND_URL`](https://docs.ryot.io/self-hosting/configuration.html), or `config.frontendUrl` in the
Helm chart, to the exact address you open Ryot at. Ryot no longer starts without it; before, it started
with Ryot Cloud's address and nobody could sign in.
