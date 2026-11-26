# Server checks

Run `pnpm --filter clear-ledger-server test` from the workspace root after making server changes. The Playwright Node suite runs identity, merchant configuration, and deposit scenarios with embedded PostgreSQL and exercises readiness and the BullMQ worker with injected dependencies.
