---
kind: fix
audience: admins
credits: [Gronda74]
---

Ryot now starts on Linux kernels that are old or lack seccomp, such as the ones in Synology NAS devices,
instead of stopping with "memory could not be supervised". Plugins are less isolated there, and the log
says so. See the
[plugin runtime requirements](https://docs.ryot.io/self-hosting/deployment.html#plugin-runtime-requirements).
