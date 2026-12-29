---
kind: fix
---

Ryot catches up sooner when Jellyfin, Emby, Plex or Kodi sends playback positions faster than Ryot can add
them. Of the positions waiting for one title, it adds the first and the latest and skips those in between.
