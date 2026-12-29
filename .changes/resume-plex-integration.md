---
kind: fix
action: after-upgrade
---

If your Plex integration paused itself, resume it in **Settings → Integrations**. Ryot counted other
messages from Plex, such as a database backup or a new device, as failed plays, and now ignores them.
