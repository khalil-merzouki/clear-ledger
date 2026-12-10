# Demo app checks

Run `pnpm --filter clear-ledger-demo test` from the workspace root after making demo app changes. Playwright starts Vite and runs the UI and local API against a controlled Merchant API and Plaid Sandbox endpoint fixture.

Run `pnpm --filter clear-ledger-server test` too when changing the Sandbox endpoint or worker. The server suite uses embedded PostgreSQL and a controlled Plaid transport to exercise reconciliation.
