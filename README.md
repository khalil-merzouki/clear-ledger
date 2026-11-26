# ClearLedger

ClearLedger is a merchant backoffice for monitoring and reviewing bank-transfer deposits. This workspace contains the React backoffice, NestJS API, BullMQ worker, and local infrastructure.

| Project                                            | Responsibility                                                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [`clear-ledger-view`](apps/clear-ledger-view/)     | Dark-blue Ledger UI using React, TypeScript, Vite, Tailwind CSS, TanStack Router and Table, Zustand, and Zod |
| [`clear-ledger-server`](apps/clear-ledger-server/) | NestJS merchant deposit API, operator workflows, identity, and configuration, with a separate BullMQ worker  |
| [`clearledger-app/`](clearledger-app/)             | Original standalone prototype, kept outside the pnpm workspace for comparison                                |

The Ledger uses PostgreSQL-backed deposits and receiving instructions. The Compose stack includes private S3-compatible proof storage, ClamAV scanning, a local proof-assessment simulator, and simulated bank receipts. See the [deposit workflow and API reference](docs/deposit-management.md).

See the [architecture decision](docs/adr/0001-pnpm-monorepo.md), [domain glossary](CONTEXT.md), and [Notion architecture requirements](https://app.notion.com/p/4212db5d7274816fbbcfec50d522f47c).

## Run the stack

Docker Engine and Docker Compose are required. From the workspace root:

```sh
docker compose up --build -d --wait
curl -fsS http://localhost:8080/api/health
docker compose exec worker node dist/smoke-queue.js
```

Open <http://localhost:8080> for Ledger. Nginx serves the frontend, supports direct route links, and forwards `/api/` to NestJS. Readiness returns HTTP 200 when PostgreSQL and Redis respond, or HTTP 503 when either is unavailable. The queue smoke command should report `BullMQ worker responded with pong`.

Run `docker compose down` to stop the stack and retain its volumes. The Compose database credentials and loopback endpoint are for local development.

## Try User Management

```sh
docker compose exec server pnpm provision:demo
```

Open [Mailpit](http://localhost:8025) and select the newest activation email for `admin@northstar.example`, the administrator for Northstar Commerce. Follow its link, choose a password, then sign in at [ClearLedger](http://localhost:8080/login) with that email, password, and the six-digit code from Mailpit. Rerun the provisioning command to replace an expired invitation while the account is pending.

Use **Team Access** to invite and manage merchant users. Open **Security settings** in the account menu to enroll a passkey or change your password. To try passkey sign-in, sign out, enter your work email, and select **Sign in with a passkey**. Keep the browser on `localhost` for development WebAuthn.

See the [endpoint reference and configuration](docs/user-management.md) and the [authentication decision](docs/adr/0002-merchant-sessions-and-step-up.md).

## Try Merchant Configuration

Sign in as a merchant admin and open **Merchant settings**. Add a receiving account for USD, EUR, CHF, or GBP, enable the currency, and use **Test routing** to preview the selected account. See the [configuration workflow and API reference](docs/merchant-configuration.md).

## Try Deposit Management

Use **Merchant settings** to enable a currency with a receiving account and create a scoped API key. Create a deposit using the [merchant API example](docs/deposit-management.md#merchant-api), then open its row in **Deposits**. In the local simulation, a supervisor or admin can import a matching receipt in **Reconciliation** and watch the Ledger update.

## Develop and check

Use Node.js 24 and the pnpm version pinned in the root package manifest.

```sh
pnpm install --frozen-lockfile
pnpm --filter clear-ledger-view dev
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build
```

`pnpm dev` starts both app development commands. For a host-run server, set `DATABASE_URL` and provide a reachable Redis instance using `REDIS_HOST` and `REDIS_PORT`. Vite proxies `/api/` to the host server at port 3000. Use `pnpm format` to apply the workspace formatting rules.

TanStack route definitions live in the view's `src/routes/`. The router generates `src/routeTree.gen.ts`. Feature code lives in `src/modules/`, with shared UI and utilities in `src/shared/`.

## Tests and coverage

Install the Chromium headless shell once, then run the workspace tests:

```sh
pnpm exec playwright install chromium --only-shell
pnpm test
```

Playwright tests Ledger against a source-mapped local Vite build. The server suite runs in Node with fake readiness and worker dependencies and an embedded PostgreSQL instance for identity, configuration, and deposit workflows. Both suites run without Docker or application infrastructure.

Each app independently requires at least **80% line coverage** and **70% branch coverage** across its handwritten TypeScript source. UI components, routes, and server entry points count. Generated routes, test code, and stylesheets are outside the line and branch metrics. Unexecuted source is included at zero coverage. Reports are written to each app's `coverage/` directory.

To run a single app and its coverage gate, use `pnpm --filter clear-ledger-view test` or `pnpm --filter clear-ledger-server test`. For focused debugging without the coverage gate:

```sh
pnpm --filter clear-ledger-view exec playwright test --grep 'searches by transfer reference' --reporter=list
pnpm --filter clear-ledger-server exec tsc -p tsconfig.test.json
pnpm --filter clear-ledger-server exec playwright test --grep 'readiness'
```
