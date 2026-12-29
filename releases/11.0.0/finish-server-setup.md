---
kind: breaking
audience: admins
action: after-upgrade
---

Old passwords no longer work, so open **Server administration → Users** and
[send a reset link](https://docs.ryot.io/self-hosting/upgrading.html#sign-in-again) to each person
who signs in with a password. For single sign-on, change the redirect URL at your provider to
`<FRONTEND_URL>/api/auth/callback/oidc`.
