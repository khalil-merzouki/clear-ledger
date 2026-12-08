# Merchant Configuration

Open **Merchant settings** as a merchant administrator. Add a receiving account in EUR before accepting deposits. You can set up accounts in any order and keep one current account per currency for EUR, USD, CHF, and GBP. A new account is available as soon as the change is verified.

New deposits use the current account in the requested currency when available and the EUR account otherwise. The EUR fallback preserves the requested amount and currency. Deposit details and the merchant API show the receiving account currency separately. Converted receipts follow the existing FX reconciliation policy. [Notion requirements](https://app.notion.com/p/4212db5d727481dea4d1d39484428660)

## Manage accounts

Enter a valid IBAN and BIC/SWIFT. An optional display label helps identify the account. The IBAN, BIC/SWIFT, and currency are fixed on each account record. Use **Replace account** to enter a new destination or **Use this account** to select a previously registered destination. The current account retires as part of the same operation. Retiring a non-EUR account sends future deposits for that currency to the EUR fallback. The EUR account can only be retired through replacement.

Each account mutation requires fresh verification by email code or passkey. Existing deposits and idempotent replays retain the original payment instructions. A new replacement deposit uses the current accounts.

## API

All paths start with `/api/merchant-configuration`. Reads and writes require an admin session for the merchant. Mutations also require the configured request origin.

| Method | Path                                 | Change kind                                                              |
| ------ | ------------------------------------ | ------------------------------------------------------------------------ |
| GET    | `/`                                  | List all four currencies, revisions, and current or retired accounts     |
| POST   | `/currencies/:currency/accounts`     | `add-account`                                                            |
| PATCH  | `/currencies/:currency/accounts/:id` | `relabel-account`, `replace-account`, `retire-account`, `select-account` |

To write, first send `{ operation: { kind: 'merchant-configuration', change }, method }` to `/api/auth/step-up/start` and complete verification. Then send `{ change, grant }` to the endpoint. Include the operation's `kind`, `currency`, and current `revision` in the change. Reload settings if the server rejects a stale revision.

- Add or replace with `iban`, `bic`, and a `label` string or `null`.
- Include `accountId` for operations on an existing account. Relabeling also requires `label`.
- Account responses use `active` to indicate the current account. A successful write returns the updated currency configuration and records the actor, action, account, and revision together.

## Upgrading existing installations

The database migration carries forward each previously enabled currency's active default and retains the other accounts in history. If a merchant has no qualifying EUR account, an admin must add or explicitly select one before the merchant can create new deposits.
