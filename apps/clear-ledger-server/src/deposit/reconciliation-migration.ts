export const reconciliationMigration = `
ALTER TABLE deposits ADD COLUMN reconciliation_status text NOT NULL DEFAULT 'evidence-unavailable'
  CHECK (reconciliation_status IN ('awaiting-funds','evidence-unavailable','unreconciled','reconciled','review-required'));
ALTER TABLE deposits ADD COLUMN reconciliation_checked_at timestamptz;
ALTER TABLE bank_receipts ADD COLUMN bank_status text NOT NULL DEFAULT 'booked'
  CHECK (bank_status IN ('booked','pending','removed','reversed','unsupported'));
ALTER TABLE bank_receipts ADD COLUMN bank_direction text NOT NULL DEFAULT 'credit'
  CHECK (bank_direction IN ('credit','debit'));
ALTER TABLE bank_receipts ADD COLUMN bank_references text[] NOT NULL DEFAULT '{}';
ALTER TABLE bank_receipts ADD COLUMN bank_date date;
ALTER TABLE bank_receipts ADD COLUMN bank_timestamp timestamptz;
ALTER TABLE bank_receipts ADD COLUMN bank_authorized_at timestamptz;
ALTER TABLE bank_receipts ADD COLUMN reliable_identity boolean NOT NULL DEFAULT true;
ALTER TABLE bank_receipts ADD COLUMN evidence_revision integer NOT NULL DEFAULT 1;
ALTER TABLE bank_receipts ADD COLUMN allocated_revision integer;
ALTER TABLE bank_receipts ADD COLUMN terminal_disposition boolean NOT NULL DEFAULT false;
UPDATE bank_receipts r SET terminal_disposition = true
FROM deposits d WHERE r.candidate_id = d.id AND r.status = 'resolved' AND d.state IN ('failed','rejected')
  AND EXISTS (SELECT 1 FROM deposit_events e WHERE e.deposit_id = d.id AND e.action = 'late-receipt-logged');
ALTER TABLE bank_receipts ADD CONSTRAINT bank_receipt_tenant_identity UNIQUE (merchant_id, id);
UPDATE bank_receipts SET bank_references = ARRAY[reference],
  bank_date = CASE WHEN bank_account_id IS NOT NULL THEN (received_at AT TIME ZONE 'UTC')::date END,
  reliable_identity = external_id NOT LIKE 'ob-review-%',
  allocated_revision = CASE WHEN allocated_id IS NOT NULL THEN 1 END;
UPDATE deposits d SET reconciliation_status = CASE
  WHEN EXISTS (SELECT 1 FROM bank_receipts r WHERE r.allocated_id = d.id AND r.review_reason IS NOT NULL) THEN 'review-required'
  WHEN EXISTS (SELECT 1 FROM bank_receipts r WHERE r.allocated_id = d.id) THEN 'reconciled'
  WHEN d.state IN ('failed','rejected') THEN 'unreconciled'
  ELSE 'evidence-unavailable' END;
CREATE INDEX reconciliation_checks_due ON deposits(reconciliation_checked_at NULLS FIRST, id);
CREATE INDEX bank_receipt_references ON bank_receipts USING gin(bank_references);
CREATE INDEX bank_receipt_search ON bank_receipts(merchant_id, iban, currency, amount_minor, received_at);
CREATE INDEX bank_receipt_candidate ON bank_receipts(candidate_id);
CREATE TABLE bank_receipt_revisions (
  merchant_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  revision integer NOT NULL,
  evidence jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (receipt_id, revision),
  FOREIGN KEY (merchant_id, receipt_id) REFERENCES bank_receipts(merchant_id, id) ON DELETE CASCADE
);
INSERT INTO bank_receipt_revisions (merchant_id, receipt_id, revision, evidence, recorded_at)
SELECT r.merchant_id, r.id, 1, jsonb_build_object('amountMinor', r.amount_minor::text, 'currency', r.currency,
  'references', r.bank_references, 'reportedReference', r.reference, 'bookingDate', r.bank_date, 'receivedAt', r.received_at,
  'status', r.bank_status, 'reviewReason', r.review_reason, 'feeMinor', r.fee_minor, 'fxRate', r.fx_rate,
  'allocationBeforeRollout', CASE WHEN e.created_at IS NOT NULL AND d.confirmation_kind IS NOT NULL THEN jsonb_build_object(
    'depositId', d.id, 'occurredAt', e.created_at,
    'action', CASE WHEN d.confirmation_kind = 'exception' THEN 'reconciliation-allocated-manual' ELSE 'reconciliation-allocated-automatic' END) END
  ), r.created_at
FROM bank_receipts r LEFT JOIN deposits d ON d.id = r.allocated_id
LEFT JOIN LATERAL (SELECT created_at FROM deposit_events
  WHERE deposit_id = d.id AND action = 'confirmed' ORDER BY id DESC LIMIT 1) e ON true;
CREATE TABLE reconciliation_reversed_pairs (
  merchant_id uuid NOT NULL,
  deposit_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  PRIMARY KEY (deposit_id, receipt_id),
  FOREIGN KEY (merchant_id, deposit_id) REFERENCES deposits(merchant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (merchant_id, receipt_id) REFERENCES bank_receipts(merchant_id, id) ON DELETE CASCADE
);
CREATE TABLE reconciliation_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  deposit_id uuid UNIQUE,
  receipt_id uuid UNIQUE,
  reasons text[] NOT NULL,
  evidence jsonb NOT NULL,
  evidence_version text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE (merchant_id, id),
  CHECK (num_nonnulls(deposit_id, receipt_id) = 1),
  FOREIGN KEY (merchant_id, deposit_id) REFERENCES deposits(merchant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (merchant_id, receipt_id) REFERENCES bank_receipts(merchant_id, id) ON DELETE CASCADE
);
CREATE INDEX reconciliation_exception_listing ON reconciliation_exceptions(merchant_id, updated_at DESC, id)
  WHERE resolved_at IS NULL;
CREATE TABLE reconciliation_investigations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL,
  exception_id uuid NOT NULL,
  evidence_version text NOT NULL,
  evidence jsonb NOT NULL,
  requested_by text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','complete','failed','superseded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  run_token uuid,
  agent_started_at timestamptz,
  completed_at timestamptz,
  result jsonb,
  trace jsonb NOT NULL DEFAULT '[]',
  FOREIGN KEY (merchant_id, exception_id) REFERENCES reconciliation_exceptions(merchant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX reconciliation_automatic_version ON reconciliation_investigations(exception_id, evidence_version)
  WHERE requested_by IS NULL;
CREATE UNIQUE INDEX reconciliation_running ON reconciliation_investigations(exception_id) WHERE status = 'running';
CREATE INDEX reconciliation_investigations_due ON reconciliation_investigations(due_at, id) WHERE status = 'queued';
CREATE INDEX reconciliation_agent_budget ON reconciliation_investigations(merchant_id, agent_started_at) WHERE agent_started_at IS NOT NULL;
`
