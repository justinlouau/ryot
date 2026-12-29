---
kind: fix
audience: developers
---

If your plugin runs the Effect of one host call twice, for example with `Effect.retry`, keep its result or
[call the host method again](https://docs.ryot.io/plugins/reference/execution.html#host-call-budget-and-cache).
The second run now fails in workflow activities, provider `details` and other runs Ryot can replay. In return,
those runs can download more, because Ryot frees each result once your script has read it.
