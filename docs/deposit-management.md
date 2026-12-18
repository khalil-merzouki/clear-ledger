# Deposit Management

This implements the [Deposit Management requirements](https://app.notion.com/p/4212db5d727481e4af47fd2bf8618d71) and [architecture constraints](https://app.notion.com/p/4212db5d7274816fbbcfec50d522f47c) with NestJS, PostgreSQL, BullMQ, Redis, Nginx, and a React backoffice. EUR, USD, CHF, and GBP use decimal strings at the API boundary and integer minor units in PostgreSQL.

The agreed replacement workflow creates a separate deposit and preserves the failed one with its original bank instructions, transfer reference, and failure reason. The merchant owns the customer record and assigns trust. ClearLedger stores the opaque customer reference and the submitted trust on each deposit. Merchants can filter deposit history by customer reference to review failures.

## Merchant API

Use a server-held API key as `Authorization: Bearer <merchant-key>`. An admin creates, rotates, or revokes keys under **Merchant settings** with email or passkey verification. The secret is shown once. Rotating a key immediately revokes its previous secret. Read, creation, and proof-upload scopes can be granted independently. Simulator credentials are issued separately. API keys derive their merchant from the credential record.

| Method | Path under `/api/merchant/v1`   | Scope                                            |
| ------ | ------------------------------- | ------------------------------------------------ |
| POST   | `/deposits`                     | `deposit:create`                                 |
| GET    | `/deposits`                     | `deposit:read`                                   |
| GET    | `/deposits/:id`                 | `deposit:read`                                   |
| POST   | `/deposits/:id/proofs`          | `proof:upload`                                   |
| GET    | `/deposits/:id/proofs/:proofId` | `deposit:read`                                   |
| POST   | `/simulation/receipts`          | `simulation:receipt` in a simulation environment |

Before creating a deposit, configure a current EUR receiving account. The example assumes `MERCHANT_API_KEY` is set in your shell.

```sh
curl --fail-with-body http://localhost:8080/api/merchant/v1/deposits \
  -H "Authorization: Bearer $MERCHANT_API_KEY" \
  -H "Idempotency-Key: create-order-510" \
  -H "Content-Type: application/json" \
  --data '{"orderReference":"order-510","customerReference":"customer-0007","amount":"125.00","currency":"EUR","trust":"high"}'
```

- Creation returns HTTP 201 with deposit ID, state, amount, and the original IBAN, BIC, and transfer reference. Replaying an equivalent request with the same key returns HTTP 200 for the same deposit with its current state and original instructions. A reused key with different data or a duplicate initial order reference returns HTTP 409.
- Amounts are positive decimal strings with at most ten whole digits and two fractional digits. EUR, USD, CHF, and GBP are supported. The deposit uses its matching current account when available and the EUR account otherwise. The response preserves the requested payment amount and currency and reports the receiving account currency in `instructions.accountCurrency`. Customer trust applies to proof policy.
- A replacement requires the failed deposit's ID in `replacesDepositId`, the same order and customer references, and a new idempotency key. Each failed deposit can have one direct replacement.
- List filters include `customerReference`, `orderReference`, `reference`, `status`, `currency`, `from`, `through`, `minAmount`, and `maxAmount`. Date bounds use UTC. Pagination uses `page` and `limit` with a maximum of 100 items per request.
- Send proof as a raw body with `Content-Type: application/pdf`, `image/jpeg`, or `image/png`. A proof submission returns HTTP 202 and a proof ID. Poll the proof endpoint for scan and assessment status. Identical files return the existing proof, and a created deposit can have up to three distinct accepted proofs.

```sh
curl --fail-with-body "http://localhost:8080/api/merchant/v1/deposits/$DEPOSIT_ID/proofs" \
  -H "Authorization: Bearer $MERCHANT_API_KEY" \
  -H "Content-Type: application/pdf" \
  --data-binary @payment-proof.pdf
```

## Operator workflow

Use the Ledger filters or search by transfer, order, deposit, or customer reference. The right-side drawer shows the original payment instructions, proof history, bank receipts, and operator activity. A five-minute review lease protects human decisions. The drawer renews it while open, supports release, and allows supervisor takeover with a reason. Receipt reconciliation can progress during review. Final mutations check the current state, version, scope, and lease inside short database transactions.

The backoffice uses cookie-authenticated endpoints under `/api/operations`, including `/deposits`, `/deposits/:id`, `/deposits/:id/lease`, `/deposits/:id/decisions`, `/receipts`, `/deposit-events`, `/deposit-policy`, and `/deposit-changes`. SSE carries tenant-scoped update notifications. The UI fetches the current data after a notification or reconnect. Stream heartbeats and lease renewals preserve the inactivity timeout. Deposit listings include the latest event time and actor; the operator view labels API, proof-assessment, and other system actors separately from merchant users.

- A pre-confirmation means provisional acceptance. A deposit can be confirmed by a verified bank match or a recorded supervisor decision. The Bank reconciliation status separately shows whether its allocation is current or needs review.
- Use **Reconciliation** to review exceptions, search unreconciled deposits and imported credits, or import a simulated receipt as a supervisor or admin. Code evaluates booked credits after a complete sync batch. Automatic matching supports exact amounts, documented fees within merchant policy, and documented FX using configured currency pairs. Fee and FX adjustments cannot combine automatically.
- A supervisor or admin can use **Select deposit** and **Select transaction** to manually reconcile a pair, or **Reverse reconciliation** beside the allocation in deposit details. Both actions require fresh verification and a reason. Manual reconciliation leaves approval to an explicit approval decision. Record late-payment disposition on the original failed or rejected deposit. Refunds take place outside ClearLedger.
- The workspace shows current status counts, open exceptions by primary reason, unmatched transactions, and dated activity counts. Bank removals and reversals flag the allocation for review while preserving the original approval and allocation history.
- Recovery begins after three weekdays from pre-confirmation at the same local time in the merchant's timezone. Northstar uses `Europe/Madrid`, and the default is UTC. Recovery supports contact notes, late reconciliation, and failure with a recorded reason. Historical deposit metadata remains in PostgreSQL.

## Plaid Sandbox

The [Open Banking requirements](https://app.notion.com/p/4302db5d727481799b67db3d4ad6396f) cover read-only access to a synthetic Spanish EUR receiving account. Merchant admins use **Merchant Settings** to connect, reauthorize, and disconnect the account. **Reconciliation** shows the connection and sync status to operators.

1. Get the client ID and Sandbox secret from the [Plaid Dashboard](https://dashboard.plaid.com/). Add `http://localhost:8080/merchant-settings` to the allowed redirect URIs.
2. Set `PLAID_CLIENT_ID`, `PLAID_SANDBOX_SECRET`, and `OPEN_BANKING_ENCRYPTION_KEY` in your local Compose environment. Generate the encryption key with `openssl rand -base64 32` and reuse it across restarts. The API and worker share this key for encrypted Plaid access tokens. The default redirect is the URL above. Set `PLAID_REDIRECT_URI` only when an equivalent redirect needs to be specified explicitly.
3. Run `docker-compose up --build -d --wait`. Sign in as a provisioned merchant admin. Configure a synthetic Spanish EUR receiving account such as `ES8999990000150000000001` with test BIC `TESTESMM`, then create a EUR deposit through the merchant API. Copy its generated transfer reference.
4. Create a [custom Sandbox user](https://plaid.com/docs/sandbox/user-custom/) with one depository checking account. Set its currency to EUR and set `numbers.international_iban` and `numbers.international_bic` to the synthetic values from step 3. Add a transaction with the same EUR amount as the deposit as a **negative** number, the generated reference in its description, and today's date for both `date_transacted` and `date_posted`. This seeds a booked credit for the initial sync. An equivalent posted credit can also be added to an existing test Item with [Plaid's Sandbox transaction endpoint](https://plaid.com/docs/api/sandbox/#sandboxtransactionscreate).
5. In **Merchant Settings**, choose **Connect bank account** and verify your identity. Use the custom Sandbox user in a Spain institution that supports Auth and Transactions. Check **Reconciliation** for the receipt and verify the deposit is **Confirmed**. Then choose **Disconnect bank account** and verify the receipt is still present.

The worker checks for new data on connection and roughly every six hours while the account remains connected. In **Reconciliation**, the connection row shows the last completed sync. Open **Sync details** to see the next scheduled check or retry in your browser’s local time. Plaid controls when it fetches fresh bank data. Throttled or incomplete syncs retry from a safe cursor, and an expired or revoked connection requires reauthorization. A retired receiving account continues syncing its original deposits while connected, including allocations subject to later bank corrections.

## Running proof processing

Local Compose uses private SeaweedFS S3-compatible storage, ClamAV, and a deterministic local assessment simulator. Files remain quarantined until a clean scan. Store the proof object in a private bucket and give the API/worker only the required bucket permissions. Keep the scanner port on the internal network. PostgreSQL records work before dispatch to BullMQ so temporary queue failures leave durable work to retry.

Set `PROOF_AI_PROVIDER=openai`, `OPENAI_API_KEY`, and `OPENAI_PROOF_MODEL` in the worker environment to use a Responses API model that supports PDF/image inputs and structured output. The worker sends the proof and the fields needed for comparison with response storage disabled. A missing provider configuration or provider failure leaves a recoverable job. Automatic pre-confirmation starts disabled for every merchant. Configure a per-currency maximum and eligible trust levels in **Deposit policies** to enable it.
[OpenAI file inputs](https://developers.openai.com/api/docs/guides/file-inputs) · [Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)

The included Compose environment is for localhost. For deployment, terminate HTTPS at Nginx using the deployment certificate and configure `APP_ORIGIN` with the public HTTPS origin. Use production secrets, a private encrypted object store, and deployment-specific access controls. Set `NODE_ENV=production` and leave `DEPOSIT_SIMULATION` disabled on any public deployment.

## Reconciliation investigations

Every actionable exception starts with a deterministic evidence review. When more investigation could help, the worker can use a model with structured output and read-only tools for merchant-scoped deposit facts, bank transactions, policy, and history. Set `OPENAI_RECONCILIATION_MODEL` and `OPENAI_API_KEY` in the worker environment to enable the full agent. The same Compose command passes these settings to the worker.

Deposit and reconciliation details show the outcome, suggested action, and evidence references. Supervisors and admins can inspect tool history and request another run. Automatic full-agent runs are limited to three per exception in a rolling 24-hour period, with one additional operator-requested run. The shared merchant cap is 50. Each run has up to eight tool calls and 60 seconds. Operators can review and act on exceptions whenever the agent is unavailable.

## Paid AI governance

The [US$20 budget](adr/0013-reserve-paid-ai-cost-in-postgresql.md) resets on the first of every UTC month. Automatic investigations wait for capacity and reconsider the latest evidence. An operator can explicitly retry a blocked manual investigation. A proof awaiting paid assessment remains available for manual review. Reconciliation allows nine model calls, eight tool calls, 3,000 generated tokens per call, and 60 seconds per run. Proof assessment allows one model call, 800 generated tokens, and 60 seconds.

A guest workspace starts with one paid reconciliation investigation per session. A registered workspace starts with three paid reconciliation investigations and one paid proof assessment per UTC day. Paid proof assessment is unavailable to guests by default. Each workspace starts with one concurrent paid execution. A platform administrator can change the quotas and inspect platform-wide usage through the operator command.

Merchant Settings shows merchant administrators the global budget and their own workspace usage as percentages. When 20% or less of the global budget remains, an in-app alert advises all workspace roles that automatic AI investigations may pause and asks them to notify their merchant administrator. When a budget or usage allowance blocks paid AI, the affected screen shows the paused status and a contact link using `AI_SUPPORT_EMAIL`. Automatic email notifications are deferred.

Set `AI_SUPPORT_EMAIL` in the Compose `.env` and recreate the server to display the contact link. The worker accepts `gpt-5.4-mini`, `gpt-4o-mini`, and `gpt-4.1-mini` or their pinned snapshots for the existing OpenAI model settings. It reserves at the model's full input context limit and standard token rates, using the same bound for images and PDFs. Per-call cost is estimated from reported usage, including cached tokens when reported. Calls with unknown usage retain their conservative cost in the budget. Update the rate table when changing provider rates or adding models. [OpenAI pricing](https://developers.openai.com/api/docs/pricing?latest-pricing-expanded=true)

Platform administrators with deployment access can inspect or update governance from the server container. The quota fields are reconciliation investigations, proof assessments, and concurrent executions in that order. The statistics report separates reserved, accounted, and token-estimated costs in USD nanodollars.

```sh
docker-compose exec server pnpm ai:governance stats
docker-compose exec server pnpm ai:governance stats 2026-12
docker-compose exec server pnpm ai:governance set-quota guest 1 0 1
docker-compose exec server pnpm ai:governance set-quota registered 3 1 1
```
