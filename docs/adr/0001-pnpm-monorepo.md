# Keep the view and server in one pnpm workspace

We chose a pnpm monorepo with independently buildable `apps/clear-ledger-view` and `apps/clear-ledger-server` to coordinate local development and dependency upgrades while retaining the HTTP API boundary. Docker Compose starts the API and the BullMQ worker as separate processes from the server project and gives the view and API one local entry point through Nginx. The original prototype stays outside the workspace as a reference for the Ledger UI port.
