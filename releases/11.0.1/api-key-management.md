---
kind: security
audience: users
action: after-upgrade
advisory: GHSA-v363-5jqw-qx67
credits: [Iceo96]
---

Only you can create or revoke API keys when signed in to the Ryot website or app. Existing keys
still work, so review [Settings → Connected apps and keys](https://docs.ryot.io/concepts/account-and-security#api-keys)
and revoke any key you don't recognize, even if you already revoked the original key.
