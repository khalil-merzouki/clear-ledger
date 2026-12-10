export const openBankingMigration = `
CREATE TABLE bank_connections (
  account_id uuid PRIMARY KEY,
  merchant_id uuid NOT NULL,
  currency text NOT NULL,
  provider text NOT NULL,
  status text NOT NULL DEFAULT 'disconnected'
    CHECK (status IN ('disconnected', 'connected', 'reconnect-required')),
  item_id text,
  access_token text,
  provider_account_id text,
  attempt_id uuid,
  attempt_session text,
  attempt_expires_at timestamptz,
  attempt_finishing boolean NOT NULL DEFAULT false,
  attempt_update boolean NOT NULL DEFAULT false,
  fresh_link_required boolean NOT NULL DEFAULT false,
  cursor text,
  history_from date,
  history_ready boolean NOT NULL DEFAULT false,
  initial_sync boolean NOT NULL DEFAULT false,
  last_sync_at timestamptz,
  next_sync_at timestamptz,
  sync_run_id uuid,
  sync_run_until timestamptz,
  failures integer NOT NULL DEFAULT 0,
  FOREIGN KEY (merchant_id, currency, account_id)
    REFERENCES receiving_accounts(merchant_id, currency, id),
  UNIQUE (provider, item_id)
);
CREATE INDEX bank_connections_due ON bank_connections(next_sync_at)
  WHERE status = 'connected';
CREATE INDEX deposits_bank_sync ON deposits(merchant_id, receiving_account_id, created_at)
  WHERE state IN ('created', 'pre-confirmed', 'to-claim');

CREATE TABLE bank_connection_removals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES bank_connections(account_id),
  provider text NOT NULL,
  item_id text NOT NULL,
  access_token text,
  due_at timestamptz NOT NULL DEFAULT now(),
  failures integer NOT NULL DEFAULT 0,
  needs_bank_action boolean NOT NULL DEFAULT false,
  UNIQUE (provider, item_id)
);
CREATE INDEX bank_connection_removals_due ON bank_connection_removals(due_at)
  WHERE NOT needs_bank_action;

ALTER TABLE bank_receipts ADD COLUMN bank_account_id uuid REFERENCES bank_connections(account_id);
ALTER TABLE bank_receipts ADD COLUMN provider_item_id text;
ALTER TABLE bank_receipts ADD COLUMN review_reason text;
CREATE INDEX bank_receipts_bank_fingerprint ON bank_receipts(bank_account_id, fingerprint)
  WHERE bank_account_id IS NOT NULL;
`

export const sandboxDemoMigration = `
ALTER TABLE bank_connections ADD COLUMN sandbox_sync_until timestamptz;

CREATE TABLE sandbox_demo_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL,
  currency text NOT NULL,
  account_id uuid NOT NULL REFERENCES bank_connections(account_id) ON DELETE CASCADE,
  item_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, currency, account_id)
    REFERENCES receiving_accounts(merchant_id, currency, id) ON DELETE CASCADE
);
CREATE INDEX sandbox_demo_items_merchant ON sandbox_demo_items(merchant_id, created_at DESC);
`
