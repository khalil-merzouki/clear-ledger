# ClearLedger

ClearLedger is a merchant deposit operations platform for bank-transfer payments. It gives merchant applications an API to create deposits and upload payment proofs, and gives merchant operators a backoffice to review deposits, configure receiving-account routing, and reconcile incoming bank receipts.

The project is an MVP and local simulation environment. Deposit and receipt flows are implemented, but the included Compose configuration does not connect to a real bank, move funds, or represent a production deployment.

## Contents

- [The problem](#the-problem)
- [Product capabilities](#product-capabilities)
- [Architecture](#architecture)
- [System design](#system-design)
- [Technology stack](#technology-stack)
- [Repository layout](#repository-layout)
- [Run locally](#run-locally)
- [Work with the merchant API](#work-with-the-merchant-api)
- [Security model](#security-model)
- [Testing and quality](#testing-and-quality)
- [Current limitations](#current-limitations)
- [Project documentation](#project-documentation)

## The problem

Bank-transfer deposit operations combine work across systems and people. A merchant creates a payment request, the customer transfers funds outside the platform, and operators may need to inspect a payment proof or resolve an unmatched or mismatched bank receipt. Meanwhile, receiving accounts, operator permissions, and evidence must remain associated with the correct merchant and deposit.

ClearLedger models these steps explicitly so that a submitted screenshot is evidence for review, while confirmation is tied to reconciliation or a recorded supervisor exception.

## Product capabilities

### Public landing page and interactive demo

- The public home page offers a primary path into the registration-free demo and a separate sign-in path to the authenticated backoffice.
- The demo runs in the same deployment with a dedicated, isolated merchant workspace per browser session. It starts as an admin and includes a synthetic user, EUR and USD receiving accounts, and deposits covering proof review, a matched receipt, and a discrepancy.
- Demo users can switch the effective session role among agent, supervisor, and admin to explore server-enforced permissions. Role switches use a simulated confirmation code; no email is sent.
- The demo allows exploration and selected actions on seeded deposits. It blocks creating deposits or accounts, inviting or changing users, uploading arbitrary proofs, and changing merchant configuration or credentials.
- Demo sessions expire after 30 minutes of inactivity. Users can restart the demo to restore its seed data. Demo content is synthetic and cannot move money.

### Merchant deposit API

- Create deposits with an amount, supported currency, merchant order reference, customer reference, and optional trust value.
- Select a receiving account by deposit currency and use the merchant’s EUR account as the fallback.
- Return immutable bank-transfer instructions and a generated transfer reference.
- Make creation idempotent using a merchant-scoped idempotency key.
- Upload a PDF, JPEG, or PNG payment proof for asynchronous scanning and assessment.
- List and inspect deposits within the API key's merchant scope.

### Operator backoffice

- Search and filter deposits by references, state, date, currency, and amount.
- Inspect original payment instructions, proof history, receipts, and operator events.
- Use expiring review leases to coordinate concurrent human decisions.
- Record provisional acceptance, rejection, failure, follow-up, and verified supervisor exceptions.
- Review bank receipts and exceptions. Local simulation covers unmatched receipts, shortfalls, overpayments, fees, and configured currency conversion. Plaid Sandbox can reconcile exact matches from a synthetic Spanish EUR receiving account.
- Receive tenant-scoped server-sent events and refetch authoritative state from the API.

### Identity and merchant configuration

- Invite users and manage agent, supervisor, and admin roles within one merchant.
- Sign in using password and emailed one-time code, or use a registered passkey.
- Require fresh operation-specific verification for sensitive changes.
- Manage one current receiving account per currency for EUR, USD, CHF, and GBP.
- Create, rotate, revoke, and scope merchant API keys from the admin interface.

## Architecture

```mermaid
flowchart LR
    Merchant["Merchant application"] -->|"HTTPS API · scoped key"| Proxy
    Operator["Merchant operator"] -->|"Browser session"| Proxy
    Proxy["Nginx reverse proxy"] --> UI["React backoffice"]
    Proxy --> API["NestJS API"]
    UI -->|"Same-origin API · SSE"| Proxy
    API --> PG[("PostgreSQL")]
    API --> Redis[("Redis")]
    API --> Mail["SMTP · Mailpit locally"]
    API --> Store[("Private proof storage")]
    API --> Queue["BullMQ queue"]
    Queue --> Worker["Background worker"]
    Worker --> PG
    Worker --> Redis
    Worker --> Store
    Worker --> Scanner["ClamAV scanner"]
    Worker --> AI["OpenAI Responses API · optional"]
```

The API and worker are separate processes built from the same NestJS server project. The React application is built into static assets and served by Nginx. Nginx sends `/api/` requests to the API and supports the server-sent event stream. PostgreSQL owns durable business state. Redis supports BullMQ job delivery and processing.

In local Compose, proof objects use SeaweedFS's S3-compatible API, ClamAV scans uploads, and proof assessment defaults to a deterministic simulator. The worker can call the OpenAI Responses API when explicitly configured.

## System design

### Deposit creation and idempotency

1. The merchant API key is checked for validity, merchant identity, and the `deposit:create` scope.
2. The API validates the request and idempotency key at the boundary.
3. Within a PostgreSQL transaction, the service serializes merchant deposit creation against configuration changes, checks for an existing idempotency key, and resolves the receiving account from current configuration.
4. The deposit row stores the selected account details and generated transfer reference. Historical instructions therefore do not change when routing settings change later.
5. The idempotency key and normalized request digest are stored with a unique merchant-scoped constraint. A matching retry returns the original deposit. Reusing the key with different request data returns a conflict.

Database constraints also protect initial order uniqueness, one linked replacement per failed deposit, unique transfer references, and receipt allocation. API amounts are decimal strings and PostgreSQL stores them as integer minor units.

### Proof assessment

Proof uploads are content-checked, limited to 10 MiB, fingerprinted, and stored outside the deposit row in private object storage. PostgreSQL records the proof and its processing state. A dispatcher publishes eligible work to BullMQ, and a separate worker scans files before assessment. Assessment failures are retained for retry or operator review.

The optional OpenAI integration sends the proof and expected payment fields to the Responses API with structured output and response storage disabled. Assessment can report a credible, inconclusive, or inconsistent proof. Proof alone never establishes that funds settled. Automatic provisional acceptance is disabled by default and requires a merchant policy.

### Reconciliation and deposit lifecycle

Bank receipts are modeled separately from customer-uploaded proofs. The local simulator and Plaid Sandbox feed the same receipt worker. The worker matches a reference, receiving account, amount, and currency. Simulated receipts also support configured fee and FX rules. Unique constraints and transactional state transitions prevent a receipt from being allocated to multiple deposits.

An exact eligible receipt, configured fee match, or configured FX match can confirm a deposit. A shortfall or overpayment requires an authorized supervisor decision. Operators can provisionally accept eligible deposits while awaiting a receipt. Those deposits move to the claims queue after three weekdays in the merchant's configured timezone if a receipt has not arrived.

### Concurrency and consistency

- PostgreSQL is the source of truth for deposits, receipts, account routing, user sessions, and audit events.
- Deposit creation uses a transaction and merchant-level serialization so it cannot select routing configuration midway through an admin update.
- Unique indexes enforce idempotency, order, transfer-reference, replacement, and receipt-allocation invariants at the database boundary.
- Review leases expire. Mutations check the current lease, state, and row version before committing.
- AI requests and object-storage operations happen outside state-changing database transactions. Results are rechecked against current state before they can affect a deposit.
- Queue jobs can be redispatched from durable PostgreSQL processing records. Receipt processing uses bounded retry state.

### Authentication and authorization

Browser operators use opaque server-side sessions in an HTTP cookie. Merchant integrations use scoped API keys whose digests are stored in PostgreSQL. Authorization is enforced by the API for each merchant and role. Sensitive user, account, and deposit operations use fresh verification grants scoped to the operation.

## Technology stack

| Area                          | Technology                           | Responsibility                                                   |
| ----------------------------- | ------------------------------------ | ---------------------------------------------------------------- |
| Language                      | TypeScript                           | Shared implementation language for frontend and backend          |
| Backoffice                    | React 19, Vite, Tailwind CSS 4       | Merchant operator interface and static asset build               |
| Frontend routing and tables   | TanStack Router, TanStack Table      | File-based routes and deposit data tables                        |
| Frontend state and validation | Zustand, Zod                         | Client state and request/response validation                     |
| API                           | NestJS 11 on Node.js 24              | Merchant and operator endpoints, business rules, auth, readiness |
| Database                      | PostgreSQL 17                        | Durable, transactional business data and explicit migrations     |
| Queue and coordination        | BullMQ 5, Redis 7                    | Asynchronous proof, receipt, and claims processing               |
| Proof objects                 | S3-compatible API, SeaweedFS locally | Private storage for uploaded payment evidence                    |
| File scanning                 | ClamAV                               | Virus scanning before proofs are made available for assessment   |
| AI assessment                 | OpenAI Responses API, optional       | Structured proof comparison when configured                      |
| Email                         | SMTP, Mailpit locally                | Invitations, sign-in codes, and recovery links                   |
| Reverse proxy                 | Nginx                                | Static frontend hosting and same-origin API/SSE routing          |
| Workspace tooling             | pnpm, ESLint, Prettier, Playwright   | Monorepo management, code quality, and tests                     |

## Repository layout

```text
apps/
  clear-ledger-view/       React backoffice, routes, feature modules, browser tests
  clear-ledger-server/     NestJS API, worker, migrations, server tests
  clear-ledger-demo/       Local deposit and Plaid Sandbox testing app
docs/
  adr/                     Architecture decision records
  deposit-management.md    Deposit API and operator workflow
  merchant-configuration.md
  user-management.md
infra/
  nginx/                   Local reverse proxy configuration
compose.yaml               Local PostgreSQL, Redis, mail, proof, API, worker, and UI
Dockerfile                 Server and frontend build targets
```

Feature-specific frontend code lives under `apps/clear-ledger-view/src/modules/`. URL and layout definitions live under `src/routes/`, and TanStack Router generates `src/routeTree.gen.ts`.

## Run locally

### Requirements

- Node.js 24
- pnpm 12.3.4
- Docker Engine and Docker Compose

### Start the local stack

From the repository root, run:

```sh
pnpm install --frozen-lockfile
docker-compose up --build -d --wait
curl -fsS http://localhost:8080/api/health
docker-compose exec worker node dist/smoke-queue.js
```

Open [http://localhost:8080](http://localhost:8080) for the public landing page. Choose **Try the demo** for the isolated interactive demo, or **Sign in** for the authenticated backoffice. Mailpit is available at [http://localhost:8025](http://localhost:8025). The readiness endpoint returns database and Redis status. The queue smoke check verifies that a BullMQ worker can process a job.

To stop the services while retaining local data, run:

```sh
docker-compose down
```

To remove the containers and their local data volumes, run:

```sh
docker-compose down --volumes
```

The Compose credentials and localhost endpoints are for local development only.

To connect a synthetic Spanish EUR receiving account, follow the [Plaid Sandbox setup and test walkthrough](docs/deposit-management.md#plaid-sandbox).

### Run the testing app

Run the local stack and sign in as a test merchant admin. In **Merchant settings**, create a Merchant API key with **Create deposits** and **Read deposits**. Use a configured synthetic receiving account for testing. The assigned account and transfer reference appear after creating a deposit, including when ClearLedger routes a currency to the EUR fallback.

Set `DEMO_MERCHANTS` in the repository root `.env` file to a JSON array with one named profile per merchant. For example, use `DEMO_MERCHANTS=[{"id":"northstar","name":"Northstar Commerce","apiKey":"cl_your_actual_merchant_key"}]`. The app reads these settings server-side.

For Plaid Sandbox, configure the [Sandbox credentials](docs/deposit-management.md#plaid-sandbox) in the root Compose environment and give the merchant a current synthetic Spanish EUR receiving account. Set `PLAID_DEMO_BRIDGE_SECRET` and `DEMO_BRIDGE_SECRET` to the same value generated with `openssl rand -hex 32`. The bridge is disabled unless configured in a simulation environment. The helper uses First Platypus Bank by default. Set `PLAID_DEMO_INSTITUTION_ID` to use another Sandbox institution that supports Auth and Transactions.

```sh
docker-compose up --build -d --wait
```

Open [http://127.0.0.1:4180](http://127.0.0.1:4180). Select a merchant, create a EUR deposit, and choose **Create Sandbox account**. **Prefill transaction** copies the deposit’s amount and its `CL…` transfer reference into the credit form. If you enter the credit manually, use the transfer reference from the payment instructions. Choose **Post booked credit**, then **Refresh status** to check reconciliation. The worker fetches and matches the credit once Plaid makes it available. If the EUR receiving account is already connected outside the helper, use a test merchant with an unconnected synthetic account.

### Provision a merchant admin

With Compose running, run `bash script/onboarding.sh` and enter a merchant name, a unique slug, and the admin's email. If you started Compose with a custom project name or Docker context, set `COMPOSE_PROJECT_NAME` or `DOCKER_CONTEXT` to match. Open the activation email in Mailpit, set the password, and sign in.

To provision the predefined Northstar test admin, run:

```sh
docker-compose exec server pnpm provision:demo
```

Open Mailpit and follow the latest activation email for `admin@northstar.example`. Set a password, then sign in at [http://localhost:8080/login](http://localhost:8080/login) with the account and its emailed verification code. The demo merchant is `Northstar Commerce`.

### Run apps outside Docker

Install dependencies first. Then start the frontend and backend with:

```sh
pnpm dev
```

Host-run API development requires a PostgreSQL database through `DATABASE_URL` and a reachable Redis service configured with `REDIS_HOST` and `REDIS_PORT`. Vite proxies API requests to the server on port 3000. Docker Compose remains the documented route for running the complete local system, including proof storage, ClamAV, and Mailpit.

## Work with the merchant API

1. Sign in as a merchant admin and add an EUR receiving account in **Merchant settings**.
2. Add receiving accounts for any other supported currencies that need their own destination.
3. Create a scoped API key from the merchant integration settings. The secret is shown once. Store it in a server-side secret manager or local shell environment, never in browser code.
4. Create a deposit with a unique order reference and idempotency key.
5. Inspect the generated transfer instructions in the response and in the **Deposits** workspace.

Example request, assuming an EUR receiving account is set up and the shell has `MERCHANT_API_KEY` set:

```sh
curl --fail-with-body http://localhost:8080/api/merchant/v1/deposits \
  -H "Authorization: Bearer $MERCHANT_API_KEY" \
  -H "Idempotency-Key: create-order-510" \
  -H "Content-Type: application/json" \
  --data '{"orderReference":"order-510","customerReference":"customer-0007","amount":"125.00","currency":"EUR","trust":"high"}'
```

The merchant API routes include:

| Method | Path                                            | Purpose                                                 |
| ------ | ----------------------------------------------- | ------------------------------------------------------- |
| `POST` | `/api/merchant/v1/deposits`                     | Create an idempotent deposit                            |
| `GET`  | `/api/merchant/v1/deposits`                     | List deposits using filters and pagination              |
| `GET`  | `/api/merchant/v1/deposits/:id`                 | Read a deposit and its original instructions            |
| `POST` | `/api/merchant/v1/deposits/:id/proofs`          | Submit a PDF/JPEG/PNG proof for asynchronous processing |
| `GET`  | `/api/merchant/v1/deposits/:id/proofs/:proofId` | Read proof processing status                            |
| `POST` | `/api/merchant/v1/simulation/receipts`          | Add a simulated receipt when simulation is enabled      |

Full request fields, filters, lifecycle details, configuration, and examples are in [docs/deposit-management.md](docs/deposit-management.md).

## Security model

- Browser API access uses same-origin cookies. Mutating identity endpoints check the configured request origin.
- Merchant API keys carry explicit scopes such as `deposit:create`, `deposit:read`, and `proof:upload`. Their plaintext secret is shown once, and its digest is stored by the service.
- User passwords are derived with Node.js `scrypt` using an individual random salt. Sign-in also requires an emailed one-time code unless the user authenticates with a passkey.
- Activation and reset links are single-use. Sessions can be revoked on account or password changes.
- Admins, supervisors, and agents have different server-enforced capabilities. Every query and mutation is scoped to the user's or key's merchant.
- Sensitive changes require a fresh verification grant associated with that specific operation.
- Uploaded proof objects are private and are not served directly from the public web root.
- Outside local HTTP localhost, configure an HTTPS `APP_ORIGIN` and a randomly generated `AUTH_CODE_SECRET` of at least 32 characters.

## Testing and quality

Run the documented workspace checks from the repository root:

```sh
pnpm typecheck
pnpm lint
pnpm format:check
pnpm build
pnpm --filter clear-ledger-server test
pnpm --filter clear-ledger-view test
```

The server tests run in Node with embedded PostgreSQL for identity, configuration, deposits, proofs, reconciliation, readiness, and worker behavior. The view suite uses Playwright to exercise the Ledger, reconciliation, identity, and configuration flows in a local Vite build. Each app's test suite enforces at least 80% line coverage and 70% branch coverage over handwritten TypeScript source.

If Playwright's Chromium headless shell is missing, install it with:

```sh
pnpm exec playwright install chromium --only-shell
```

## Current limitations

- Bank data comes from the local simulator or Plaid Sandbox. Real bank access and moving funds are outside the current scope.
- Local Compose uses development credentials, local proof storage, Mailpit, and simulation settings. It is not a production deployment configuration.
- Proof assessment can use the local simulator or optional OpenAI configuration. The project does not include a model evaluation corpus or measured accuracy report.
- The API and worker emit basic error logs and the API exposes a dependency readiness check. Distributed tracing, Jaeger/OpenTelemetry, metrics dashboards, and alerting are not configured.
- There is no Redis cache for merchant routing configuration and no cold-storage archival pipeline for historical deposits.
- Availability targets, performance objectives, retention periods, recovery objectives, and deployment environment remain to be specified.

## Project documentation

- [Deposit management](docs/deposit-management.md)
- [Merchant configuration](docs/merchant-configuration.md)
- [User management](docs/user-management.md)
- [ADR 0001: pnpm monorepo](docs/adr/0001-pnpm-monorepo.md)
- [ADR 0002: merchant sessions and step-up](docs/adr/0002-merchant-sessions-and-step-up.md)
- [ADR 0003: receiving account identity](docs/adr/0003-receiving-account-identity.md)
- [ADR 0004: deposit history and receipt allocation](docs/adr/0004-deposit-history-and-receipt-allocation.md)
- [MVP requirements and epics in Notion](https://app.notion.com/p/4212db5d72748172b817df8532ad8c30)
