---
kind: fix
audience: admins
---

Ryot tries again when S3-compatible storage is briefly busy or refuses a write for a moment. When a write
still fails, the server log names the storage's error code.
