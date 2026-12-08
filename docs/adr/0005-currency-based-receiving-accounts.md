# Select receiving accounts by currency

Status: Accepted on 2026-12-01.

Use one current receiving account per merchant and supported currency (EUR, USD, CHF, and GBP). Select the account for the requested deposit currency when one exists. Otherwise, use the merchant's current EUR account. This removes the need to maintain currency switches, per-currency defaults, and rules based on amount or customer trust. Customer trust still applies to proof policy.

Merchants can set up accounts in any order. New deposits require a current EUR account, and a new receiving account is available immediately. Admins can retire a non-EUR account or replace an account for the same currency. Replacing EUR atomically keeps the fallback available throughout the change. Account mutations require fresh verification. Keep each account's currency, IBAN, and BIC/SWIFT fixed and retain retired accounts in history.

The EUR fallback selects the destination and preserves the requested amount and currency. A receipt that arrives in EUR can reconcile automatically if the merchant configured the receipt-to-deposit currency pair and the executed rate yields the expected amount. Other converted receipts go to reconciliation review. This keeps payment instructions independent of FX quotes.

Existing deposits and idempotent replays retain the original instructions. A replacement deposit uses the current accounts when it is created. At rollout, carry forward the active default for each previously enabled currency and retain the other accounts in history. If a merchant has no qualifying EUR account, pause new deposits until an admin selects or adds one.
