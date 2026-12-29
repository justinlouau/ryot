# Backend SDK

- The `package.json` export entry modules are aggregation points; internal imports use defining modules in `src/core/`, `src/graphql/` and `src/workflow/`.
- Export only backend-only code.
- Keep compiler-recognized host operation declarations in `src/core/host-contracts.ts`.
