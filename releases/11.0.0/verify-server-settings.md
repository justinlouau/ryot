---
kind: breaking
audience: admins
action: before-upgrade
---

Allow [local services](https://docs.ryot.io/self-hosting/configuration.html#private-network-access)
in `SERVER_EGRESS_ALLOWED_NETWORKS`, which replaces `NOTIFICATIONS_ALLOW_PRIVATE_NETWORKS`.
To avoid startup errors, set [`SERVER_SMTP_SERVER`, `SERVER_SMTP_USER` and `SERVER_SMTP_PASSWORD`](https://docs.ryot.io/self-hosting/configuration.html#smtp-delivery-settings)
together or leave all three unset, and do the same for the three [single sign-on settings](https://docs.ryot.io/self-hosting/configuration.html#oidc-provider).
