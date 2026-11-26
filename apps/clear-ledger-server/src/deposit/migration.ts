export const depositMigration = `
CREATE TABLE merchant_deposit_policies (
  merchant_id uuid PRIMARY KEY REFERENCES merchants(id),
  policy jsonb NOT NULL
);
INSERT INTO merchant_deposit_policies (merchant_id, policy)
  SELECT id, '{"timezone":"Europe/Madrid","auto":{},"fees":{},"fx":[]}' FROM merchants WHERE slug = 'northstar-demo';

CREATE TABLE merchant_api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  label text NOT NULL,
  digest text NOT NULL UNIQUE,
  scopes text[] NOT NULL CHECK (cardinality(scopes) > 0),
  created_by uuid NOT NULL REFERENCES merchant_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX merchant_api_keys_by_merchant ON merchant_api_keys (merchant_id, created_at);

CREATE TABLE deposits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  order_reference text NOT NULL,
  customer_reference text NOT NULL,
  trust text,
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 999999999999),
  currency text NOT NULL CHECK (currency IN ('USD','EUR','CHF','GBP')),
  receiving_account_id uuid NOT NULL,
  iban text NOT NULL,
  bic text NOT NULL,
  account_label text,
  routing_rule_id uuid,
  transfer_reference text NOT NULL UNIQUE,
  replaces_id uuid,
  state text NOT NULL DEFAULT 'created' CHECK (state IN ('created','pre-confirmed','confirmed','to-claim','failed','rejected')),
  version integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  preconfirmed_at timestamptz,
  claim_due_at timestamptz,
  failure_reason text,
  confirmation_kind text CHECK (confirmation_kind IN ('exact','fee','fx','exception')),
  UNIQUE (merchant_id, id),
  FOREIGN KEY (merchant_id, currency, receiving_account_id) REFERENCES receiving_accounts(merchant_id, currency, id),
  FOREIGN KEY (merchant_id, replaces_id) REFERENCES deposits(merchant_id, id)
);
CREATE UNIQUE INDEX deposit_initial_order ON deposits(merchant_id, order_reference) WHERE replaces_id IS NULL;
CREATE UNIQUE INDEX deposit_single_replacement ON deposits(merchant_id, replaces_id) WHERE replaces_id IS NOT NULL;
CREATE INDEX deposit_listing ON deposits(merchant_id, created_at DESC, id);
CREATE INDEX deposit_customers ON deposits(merchant_id, customer_reference, created_at DESC);
CREATE INDEX deposit_claims ON deposits(claim_due_at) WHERE state = 'pre-confirmed';

CREATE TABLE deposit_requests (
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  key_digest text NOT NULL,
  payload_digest text NOT NULL,
  deposit_id uuid NOT NULL,
  PRIMARY KEY (merchant_id, key_digest),
  FOREIGN KEY (merchant_id, deposit_id) REFERENCES deposits(merchant_id, id)
);

CREATE TABLE deposit_proofs (
  id uuid PRIMARY KEY,
  deposit_id uuid NOT NULL REFERENCES deposits(id),
  fingerprint text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('application/pdf','image/jpeg','image/png')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  status text NOT NULL DEFAULT 'quarantined' CHECK (status IN ('quarantined','clean','rejected','scan-error','assessed','assessment-error')),
  outcome text CHECK (outcome IN ('credible','inconclusive','inconsistent')),
  assessment text,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (deposit_id, fingerprint)
);
CREATE INDEX deposit_proofs_pending ON deposit_proofs(next_attempt_at) WHERE status IN ('quarantined','clean');

CREATE TABLE deposit_review_leases (
  deposit_id uuid PRIMARY KEY REFERENCES deposits(id),
  user_id uuid NOT NULL REFERENCES merchant_users(id),
  token_digest text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE bank_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  external_id text NOT NULL,
  fingerprint text NOT NULL,
  reference text NOT NULL,
  iban text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 999999999999),
  currency text NOT NULL CHECK (currency IN ('USD','EUR','CHF','GBP')),
  fee_minor bigint,
  fx_rate text,
  received_at timestamptz NOT NULL,
  candidate_id uuid,
  allocated_id uuid,
  status text NOT NULL CHECK (status IN ('pending','unmatched','shortfall','overpayment','mismatch','late','matched','resolved')),
  actor text NOT NULL,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, external_id),
  UNIQUE (allocated_id),
  FOREIGN KEY (merchant_id, candidate_id) REFERENCES deposits(merchant_id, id),
  FOREIGN KEY (merchant_id, allocated_id) REFERENCES deposits(merchant_id, id)
);
CREATE INDEX bank_receipt_listing ON bank_receipts(merchant_id, created_at DESC);
CREATE INDEX bank_receipt_pending ON bank_receipts(next_attempt_at) WHERE status = 'pending';

CREATE TABLE deposit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  deposit_id uuid,
  actor text NOT NULL,
  action text NOT NULL,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (merchant_id, deposit_id) REFERENCES deposits(merchant_id, id)
);
CREATE INDEX deposit_event_stream ON deposit_events(merchant_id, id);
CREATE INDEX deposit_history ON deposit_events(deposit_id, id DESC);
`
