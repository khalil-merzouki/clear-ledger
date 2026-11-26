# Merchant Configuration

The [Notion requirements](https://app.notion.com/p/4212db5d727481dea4d1d39484428660) cover currencies, receiving accounts, defaults, routing rules, evaluation, and permissions. Open **Merchant settings** while signed in as a merchant administrator.

## Set up a currency

1. Select USD, EUR, CHF, or GBP. Each starts disabled.
2. Add an active receiving account with an IBAN and BIC/SWIFT. An optional display label helps identify the account in the workspace. The first receiving account becomes the currency default.
3. Enable the currency. Open **Routing rules** to set priority before or after enabling the currency. Each new rule starts inactive at the bottom of that currency's list.
4. On **Routing rules**, use **Test routing** to enter a sample amount and optional trust level. The result identifies the first matching active rule or the currency default.

IBANs are validated against country format and checksum. BIC/SWIFT validation checks structure. The receiving account currency, IBAN, and BIC/SWIFT are fixed after registration. To replace bank details, add the new account, change the default if needed, and deactivate rules pointing to the old account before deactivating it.

Currency, account, default, and rule changes each require fresh verification by email code or passkey. An enabled currency must retain an active default. If you disable the currency and then deactivate its default, choose an active default before re-enabling it. You can deactivate and reactivate rules. A rule's currency and target account are fixed, while its amount bounds, trust condition, and priority can change.

## API

All paths start with `/api/merchant-configuration`. Reads and writes require an admin session for the merchant. Mutations and routing tests also require the configured request origin.

| Method | Path                                 | Change kind                                                      |
| ------ | ------------------------------------ | ---------------------------------------------------------------- |
| GET    | `/`                                  | List all four currencies, their accounts, defaults, and rules    |
| PATCH  | `/currencies/:currency`              | `currency-status`                                                |
| PUT    | `/currencies/:currency/default`      | `set-default`                                                    |
| POST   | `/currencies/:currency/accounts`     | `add-account`                                                    |
| PATCH  | `/currencies/:currency/accounts/:id` | `relabel-account` or `account-status`                            |
| POST   | `/currencies/:currency/rules`        | `add-rule`                                                       |
| PATCH  | `/currencies/:currency/rules/:id`    | `edit-rule` or `rule-status`                                     |
| PUT    | `/currencies/:currency/rule-order`   | `rule-order`                                                     |
| POST   | `/routing-test`                      | Evaluate the supplied `currency`, `amount`, and optional `trust` |

To write, first send `{ operation: { kind: 'merchant-configuration', change }, method }` to `/api/auth/step-up/start` and complete verification. Then send `{ change, grant }` to the endpoint. The `change` object includes its `kind`, `currency`, and current `revision`, plus its operation fields. A stale revision is rejected. Reload settings before reviewing a replacement change.

- Send `enabled` for a currency status change and `accountId` for a default change.
- Add an account with `iban`, `bic`, and a `label` string or `null`. Edit its label with `accountId` and `label`, or change its status with `accountId` and `active`.
- Add a rule with `accountId` and `conditions`. Edit one with `ruleId` and `conditions`, or change its status with `ruleId` and `active`. Conditions require at least one of `minAmount`, `maxAmount`, or `trust`. Supply `null` for unused fields.
- Send the full ordered `ruleIds` list to save priority. The lowest priority number is evaluated first.
- Use decimal strings such as `"125.00"` for amounts. Bounds are inclusive. A rule with both amount and trust conditions requires both to match. Trust accepts `low`, `medium`, `high`, or `vip`. Missing or unsupported trust in a routing test skips trust-dependent rules.

Routing reads one PostgreSQL snapshot. A successful write returns the updated currency configuration and records the actor, action, affected entity where applicable, and new revision in the same transaction. Account details are only returned to authorized admins.

The routing test leaves deposits untouched. The [deposit creation transaction](deposit-management.md) uses the same evaluator and saves the original payment instructions.
