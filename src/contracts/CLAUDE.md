# contracts/
Rules:
- `__fixtures__/v3/` is copied verbatim from the Go Host (`pnpm sync:fixtures`); never hand-edit fixtures.
- camelCase wire fields are validated once here via Zod; opaque IDs and provider-neutral semantic items are the only screen-facing contract.
