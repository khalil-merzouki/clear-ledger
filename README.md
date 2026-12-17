<p align="center">
  <img src="docs/assets/clearledger-mark.svg" width="80" height="80" alt="" />
</p>

<h1 align="center">ClearLedger</h1>

<p align="center"><strong>Bank-transfer deposits from request to reconciliation</strong></p>

<p align="center">
  <a href="#visuals">Visuals</a> · <a href="#tech-stack">Tech stack</a> · <a href="#try-it-locally">Try the demo</a>
</p>

## The problem

**Deposit requests**, **payment proofs**, and **bank receipts** arrive separately. When a reference is missing or an amount differs, merchant teams have to work out which transfer belongs to which deposit.

## The solution

ClearLedger connects the merchant’s deposit **API** with an operator **workspace**. A merchant app creates the deposit and sends the customer its transfer instructions. The operations team can then follow that deposit from the customer’s proof through the bank receipt and any decision that follows.

### How it works

```mermaid
flowchart LR
    Request["Merchant creates deposit"] --> Transfer["Customer transfers using the reference"]
    Transfer --> Receipt["ClearLedger checks bank receipt"]
    Transfer -. "Optional proof" .-> Review["Operator reviews"]
    Receipt -->|Match| Confirmed["Deposit confirmed"]
    Receipt -->|Discrepancy| Review
```

### Features

1. **Deposit creation and routing.** Create deposits through the merchant API and get bank details and a unique transfer reference. ClearLedger chooses the receiving account by currency and handles retries without creating duplicate deposits.
2. **Payment proof review.** Upload a PDF or image, track its scan and assessment status, and review it alongside the original instructions. Operators can provisionally accept eligible deposits while waiting for the bank.
3. **Operator workspace.** Search and filter deposits, track their status, and see proofs, receipts, and decision history in one place. Operators can take ownership of a review to avoid overlapping decisions.
4. **Bank reconciliation.** Check receipts from the local simulator or Plaid Sandbox against the deposit’s reference, receiving account, amount, and currency. ClearLedger confirms eligible matches automatically and surfaces shortfalls, overpayments, and unmatched credits for review.
5. **Exceptions and recovery.** Supervisors can verify manual matches, reverse allocations, and record approval decisions. Overdue deposits that were provisionally accepted move to Recovery for follow-up or late reconciliation.
6. **Optional AI assistance.** Assess payment proofs and investigate reconciliation exceptions with AI. Budget and usage limits control paid requests.
7. **Merchant onboarding and team access.** Set up a workspace, invite teammates, and assign agent, supervisor, or admin roles. Sign in with a password and emailed code or with a registered passkey.
8. **Merchant settings.** Manage receiving accounts for EUR, USD, CHF, and GBP, configure deposit policies, and create, rotate, or revoke scoped API keys.
9. **Interactive demo.** Explore the operator workflow with synthetic deposits and switch between team roles without signing up.

## Visuals

<table width="100%">
  <tbody>
    <tr>
      <td width="450" align="center" valign="top">
        <a href="docs/assets/clearledger-landing.png"><img src="docs/assets/clearledger-landing.png" width="450" alt="ClearLedger landing page with links to create an account or try the demo" /></a>
        <br /><strong>Landing page</strong>
      </td>
      <td width="450" align="center" valign="top">
        <a href="docs/assets/clearledger-workspace.png"><img src="docs/assets/clearledger-workspace.png" width="450" alt="Deposit workspace with proof review, pending transfer, and confirmed deposit statuses" /></a>
        <br /><strong>Deposit workspace</strong>
      </td>
    </tr>
    <tr>
      <td width="450" align="center" valign="top">
        <a href="docs/assets/clearledger-proof-review.png"><img src="docs/assets/clearledger-proof-review.png" width="450" alt="Deposit details with original transfer instructions and a customer payment proof" /></a>
        <br /><strong>Payment proof review</strong>
      </td>
      <td width="450" align="center" valign="top">
        <a href="docs/assets/clearledger-reconciliation.png"><img src="docs/assets/clearledger-reconciliation.png" width="450" alt="Reconciliation workspace showing unmatched bank credits and incoming receipts" /></a>
        <br /><strong>Bank reconciliation</strong>
      </td>
    </tr>
  </tbody>
</table>

## Tech stack

<table width="100%">
  <thead>
    <tr>
      <th width="145" align="left" scope="col">Component</th>
      <th width="250" align="left" scope="col">Technology</th>
      <th width="900" align="left" scope="col">Description</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <th align="left" scope="row">Frontend</th>
      <td align="left">
        <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/react/react-original.svg" width="50" height="50" alt="React" />
        <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/vite/vite-original.svg" width="50" height="50" alt="Vite" />
        <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/tailwindcss/tailwindcss-original.svg" width="50" height="50" alt="Tailwind CSS" />
        <br />
        <img src="https://tanstack.com/favicon-light.svg" width="50" height="50" alt="TanStack Router and TanStack Table" title="TanStack Router and TanStack Table" />
        <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/zustand/zustand-original.svg" width="50" height="50" alt="Zustand" />
      </td>
      <td>React, Vite, and Tailwind CSS power the operator workspace. TanStack Router handles navigation, TanStack Table powers deposit lists, and Zustand manages client state.</td>
    </tr>
    <tr>
      <th align="left" scope="row">API</th>
      <td align="left">
        <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/typescript/typescript-original.svg" width="50" height="50" alt="TypeScript" />
        <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/nestjs/nestjs-original.svg" width="50" height="50" alt="NestJS" />
        <img src="https://cdn.simpleicons.org/zod/4F8CE8" width="50" height="50" alt="Zod" />
      </td>
      <td>NestJS serves the merchant and operator APIs. TypeScript is used across the app, and Zod validates API data.</td>
    </tr>
    <tr>
      <th align="left" scope="row">Data and jobs</th>
      <td align="left">
        <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/postgresql/postgresql-original.svg" width="50" height="50" alt="PostgreSQL" />
        <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/redis/redis-original.svg" width="50" height="50" alt="Redis" />
        <img src="docs/assets/bullmq-mark.png" width="50" height="50" alt="BullMQ" />
      </td>
      <td>PostgreSQL stores deposits, receipts, and operator activity. BullMQ uses Redis to queue proof processing and reconciliation jobs.</td>
    </tr>
    <tr>
      <th align="left" scope="row">Local stack</th>
      <td align="left">
        <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/docker/docker-original.svg" width="50" height="50" alt="Docker Compose" />
        <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/nginx/nginx-original.svg" width="50" height="50" alt="Nginx" />
        <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/pnpm/pnpm-original.svg" width="50" height="50" alt="pnpm" />
      </td>
      <td>Docker Compose runs the local services, Nginx serves the frontend and routes API traffic, and pnpm manages the workspace.</td>
    </tr>
  </tbody>
</table>

## Try it locally

Install **Node.js 24**, **pnpm 12.3.4**, and **Docker Compose**. Then run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
docker-compose up --build -d --wait
```

Open [the interactive demo](http://localhost:8080/demo) to explore example deposits and try the agent, supervisor, and admin roles. The demo uses synthetic data and simulates bank activity.

[Developer guide](docs/development.md) · [Deposit API and operator workflow](docs/deposit-management.md)
