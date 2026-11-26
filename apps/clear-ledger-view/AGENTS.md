# View checks

Run `pnpm --filter clear-ledger-view test` from the workspace root after making view changes. Playwright runs the Ledger, Reconciliation, User Management, and Merchant Configuration browser suites against a local Vite build. Run `pnpm exec playwright install chromium --only-shell` if the Chromium headless shell is missing.
