---
kind: feature
audience: developers
---

A sink integration provider can name an operation in `supersede` that says which waiting webhook deliveries
newer ones have made pointless. Ryot removes those without importing them. See
[Superseded deliveries](https://docs.ryot.io/plugins/reference/imports-and-ingestion.html#superseded-deliveries).
