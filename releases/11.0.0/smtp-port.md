---
kind: feature
audience: admins
---

For [notification emails](https://docs.ryot.io/self-hosting/configuration.html#smtp-delivery-settings),
set `SERVER_SMTP_PORT=587` for STARTTLS or keep port 465 for implicit TLS. On other ports, Ryot
requires STARTTLS unless you set `SERVER_SMTP_SECURE=true` for implicit TLS.
