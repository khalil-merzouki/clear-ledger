-- +goose Up
-- +goose StatementBegin
DO $baseline$
BEGIN
  -- Share the startup migration lock and history with the API and worker.
  PERFORM pg_advisory_xact_lock(hashtext('clearledger-migrations'));
  CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY);

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0001-user-management') THEN
    CREATE TABLE merchants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug text NOT NULL UNIQUE,
      name text NOT NULL
    );
    CREATE TABLE merchant_users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      merchant_id uuid NOT NULL REFERENCES merchants(id),
      email text NOT NULL UNIQUE CHECK (email = lower(email)),
      role text NOT NULL CHECK (role IN ('agent', 'supervisor', 'admin')),
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'disabled')),
      password_hash text,
      auth_version integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX merchant_users_by_merchant ON merchant_users(merchant_id);
    CREATE TABLE user_links (
      digest text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES merchant_users(id),
      kind text NOT NULL CHECK (kind IN ('activation', 'reset')),
      expires_at timestamptz NOT NULL
    );
    CREATE UNIQUE INDEX user_links_latest ON user_links(user_id, kind);
    CREATE TABLE user_sessions (
      digest text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES merchant_users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX user_sessions_by_user ON user_sessions(user_id);
    CREATE TABLE user_passkeys (
      id text PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES merchant_users(id),
      label text NOT NULL,
      public_key bytea NOT NULL,
      counter bigint NOT NULL,
      transports text[] NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX user_passkeys_by_user ON user_passkeys(user_id);
    CREATE TABLE auth_challenges (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      kind text NOT NULL,
      user_id uuid REFERENCES merchant_users(id),
      auth_version integer NOT NULL,
      session_digest text,
      operation text,
      secret text NOT NULL,
      attempts integer NOT NULL DEFAULT 0,
      issued_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL
    );
    CREATE INDEX auth_challenges_expiry ON auth_challenges(expires_at);
    CREATE TABLE auth_grants (
      digest text PRIMARY KEY,
      session_digest text NOT NULL REFERENCES user_sessions(digest) ON DELETE CASCADE,
      operation text NOT NULL,
      expires_at timestamptz NOT NULL
    );
    CREATE TABLE auth_rate_limits (
      key text PRIMARY KEY,
      attempts integer NOT NULL,
      expires_at timestamptz NOT NULL
    );
    INSERT INTO schema_migrations (version) VALUES ('0001-user-management');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0002-merchant-configuration') THEN
    CREATE TABLE merchant_currencies (
      merchant_id uuid NOT NULL REFERENCES merchants(id),
      currency text NOT NULL CHECK (currency IN ('USD', 'EUR', 'CHF', 'GBP')),
      enabled boolean NOT NULL DEFAULT false,
      default_account_id uuid,
      revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
      PRIMARY KEY (merchant_id, currency),
      CHECK (NOT enabled OR default_account_id IS NOT NULL)
    );

    CREATE TABLE receiving_accounts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      merchant_id uuid NOT NULL,
      currency text NOT NULL,
      iban text NOT NULL CHECK (iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$'),
      bic text NOT NULL CHECK (bic ~ '^[A-Z0-9]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$'),
      label text CHECK (length(label) BETWEEN 1 AND 80),
      active boolean NOT NULL DEFAULT true,
      FOREIGN KEY (merchant_id, currency) REFERENCES merchant_currencies(merchant_id, currency),
      UNIQUE (merchant_id, currency, id),
      UNIQUE (merchant_id, currency, iban)
    );

    ALTER TABLE merchant_currencies ADD FOREIGN KEY (merchant_id, currency, default_account_id)
      REFERENCES receiving_accounts(merchant_id, currency, id);

    CREATE TABLE routing_rules (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      merchant_id uuid NOT NULL,
      currency text NOT NULL,
      account_id uuid NOT NULL,
      active boolean NOT NULL DEFAULT false,
      priority integer NOT NULL CHECK (priority > 0),
      min_minor bigint CHECK (min_minor BETWEEN 0 AND 999999999999),
      max_minor bigint CHECK (max_minor BETWEEN 0 AND 999999999999),
      trust text CHECK (trust IN ('low', 'medium', 'high', 'vip')),
      FOREIGN KEY (merchant_id, currency, account_id)
        REFERENCES receiving_accounts(merchant_id, currency, id),
      UNIQUE (merchant_id, currency, priority) DEFERRABLE INITIALLY DEFERRED,
      CHECK (min_minor IS NOT NULL OR max_minor IS NOT NULL OR trust IS NOT NULL),
      CHECK (min_minor <= max_minor)
    );

    CREATE TABLE merchant_configuration_events (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      merchant_id uuid NOT NULL,
      currency text NOT NULL,
      actor_id uuid NOT NULL REFERENCES merchant_users(id),
      action text NOT NULL,
      entity_id uuid,
      revision integer NOT NULL CHECK (revision > 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (merchant_id, currency) REFERENCES merchant_currencies(merchant_id, currency),
      UNIQUE (merchant_id, currency, revision)
    );
    INSERT INTO schema_migrations (version) VALUES ('0002-merchant-configuration');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0003-active-receiving-account-constraints') THEN
    ALTER TABLE receiving_accounts
      ADD CONSTRAINT receiving_accounts_state_key UNIQUE (merchant_id, currency, id, active);

    ALTER TABLE merchant_currencies
      ADD COLUMN default_requires_active boolean GENERATED ALWAYS AS (true) STORED,
      ADD CONSTRAINT currency_default_is_active
        FOREIGN KEY (merchant_id, currency, default_account_id, default_requires_active)
        REFERENCES receiving_accounts(merchant_id, currency, id, active);

    ALTER TABLE routing_rules
      ADD COLUMN target_requires_active boolean GENERATED ALWAYS AS (CASE WHEN active THEN true END) STORED,
      ADD CONSTRAINT routing_rule_target_is_active
        FOREIGN KEY (merchant_id, currency, account_id, target_requires_active)
        REFERENCES receiving_accounts(merchant_id, currency, id, active);
    INSERT INTO schema_migrations (version) VALUES ('0003-active-receiving-account-constraints');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0004-deposit-management') THEN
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
    INSERT INTO schema_migrations (version) VALUES ('0004-deposit-management');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0005-demo-workspaces') THEN
    ALTER TABLE user_sessions
      ADD COLUMN is_demo boolean NOT NULL DEFAULT false,
      ADD COLUMN demo_role text CHECK (demo_role IN ('agent', 'supervisor', 'admin'));

    CREATE TABLE demo_workspaces (
      session_digest text PRIMARY KEY REFERENCES user_sessions(digest) ON DELETE CASCADE,
      merchant_id uuid NOT NULL UNIQUE REFERENCES merchants(id),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX demo_workspaces_merchant ON demo_workspaces(merchant_id);
    INSERT INTO schema_migrations (version) VALUES ('0005-demo-workspaces');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0006-currency-receiving-accounts') THEN
    -- Keep prior routing rules for historical deposits and audit records.
    ALTER TABLE routing_rules DROP CONSTRAINT routing_rule_target_is_active;
    ALTER TABLE routing_rules DROP COLUMN target_requires_active;
    ALTER TABLE routing_rules RENAME TO legacy_routing_rules;

    -- Only the active default of a previously enabled currency becomes current.
    ALTER TABLE merchant_currencies DROP CONSTRAINT currency_default_is_active;
    UPDATE receiving_accounts AS account
    SET active = false
    FROM merchant_currencies AS configuration
    WHERE account.merchant_id = configuration.merchant_id
      AND account.currency = configuration.currency
      AND account.active
      AND (NOT configuration.enabled OR account.id IS DISTINCT FROM configuration.default_account_id);

    ALTER TABLE merchant_currencies DROP COLUMN enabled, DROP COLUMN default_account_id,
      DROP COLUMN default_requires_active;
    ALTER TABLE receiving_accounts DROP CONSTRAINT receiving_accounts_state_key;
    CREATE UNIQUE INDEX one_current_receiving_account
      ON receiving_accounts (merchant_id, currency) WHERE active;

    -- Previous deposits always used a same-currency account.
    ALTER TABLE deposits ADD COLUMN account_currency text;
    UPDATE deposits SET account_currency = currency;
    ALTER TABLE deposits
      ALTER COLUMN account_currency SET NOT NULL,
      DROP CONSTRAINT deposits_merchant_id_currency_receiving_account_id_fkey,
      ADD CONSTRAINT deposit_receiving_account_currency CHECK (account_currency IN (currency, 'EUR')),
      ADD CONSTRAINT deposit_receiving_account_fk
        FOREIGN KEY (merchant_id, account_currency, receiving_account_id)
        REFERENCES receiving_accounts (merchant_id, currency, id);
    INSERT INTO schema_migrations (version) VALUES ('0006-currency-receiving-accounts');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0007-merchant-onboarding') THEN
    ALTER TABLE merchants ADD COLUMN business_registration_number text;

    CREATE TABLE merchant_signups (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text NOT NULL UNIQUE CHECK (email = lower(email)),
      password_hash text NOT NULL,
      auth_version integer NOT NULL DEFAULT 0,
      browser_digest text,
      confirmation_digest text UNIQUE,
      confirmation_expires_at timestamptz,
      reset_digest text UNIQUE,
      reset_expires_at timestamptz,
      setup_digest text UNIQUE,
      confirmed_at timestamptz,
      expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
    );
    CREATE INDEX merchant_signups_expiry ON merchant_signups(expires_at);
    INSERT INTO schema_migrations (version) VALUES ('0007-merchant-onboarding');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0008-open-banking') THEN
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
    INSERT INTO schema_migrations (version) VALUES ('0008-open-banking');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0009-sandbox-demo-items') THEN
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
    INSERT INTO schema_migrations (version) VALUES ('0009-sandbox-demo-items');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0010-deposit-reconciliation') THEN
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
    INSERT INTO schema_migrations (version) VALUES ('0010-deposit-reconciliation');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0011-ai-governance') THEN
    CREATE TABLE ai_workspace_quotas (
      tier text PRIMARY KEY CHECK (tier IN ('guest', 'registered')),
      reconciliation integer NOT NULL CHECK (reconciliation BETWEEN 0 AND 10000),
      proof integer NOT NULL CHECK (proof BETWEEN 0 AND 10000),
      concurrent integer NOT NULL CHECK (concurrent BETWEEN 0 AND 100)
    );
    INSERT INTO ai_workspace_quotas VALUES ('guest', 1, 0, 1), ('registered', 3, 1, 1);

    -- Keep spending history when a temporary workspace is removed.
    CREATE TABLE ai_executions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id uuid NOT NULL,
      tier text NOT NULL CHECK (tier IN ('guest', 'registered')),
      feature text NOT NULL CHECK (feature IN ('reconciliation', 'proof')),
      work_id uuid NOT NULL,
      attempt integer NOT NULL,
      model text NOT NULL,
      budget_month date NOT NULL,
      quota_day date NOT NULL,
      admitted_at timestamptz NOT NULL,
      deadline_at timestamptz NOT NULL,
      max_calls integer NOT NULL CHECK (max_calls > 0),
      per_call_bound bigint NOT NULL CHECK (per_call_bound > 0),
      reserved_nanos bigint NOT NULL CHECK (reserved_nanos > 0),
      accounted_nanos bigint CHECK (accounted_nanos >= 0),
      tool_calls integer NOT NULL DEFAULT 0 CHECK (tool_calls >= 0),
      outcome text CHECK (outcome IN ('complete', 'failed', 'expired')),
      settled_at timestamptz,
      UNIQUE (feature, work_id, attempt)
    );
    CREATE INDEX ai_executions_month ON ai_executions(budget_month);
    CREATE INDEX ai_executions_workspace ON ai_executions(workspace_id, quota_day);
    CREATE INDEX ai_executions_active ON ai_executions(deadline_at) WHERE settled_at IS NULL;

    CREATE TABLE ai_model_calls (
      execution_id uuid NOT NULL REFERENCES ai_executions(id),
      call_number integer NOT NULL CHECK (call_number > 0),
      started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      provider_request_id text,
      input_tokens integer CHECK (input_tokens >= 0),
      cached_input_tokens integer CHECK (cached_input_tokens BETWEEN 0 AND input_tokens),
      output_tokens integer CHECK (output_tokens >= 0),
      estimated_nanos bigint CHECK (estimated_nanos >= 0),
      PRIMARY KEY (execution_id, call_number)
    );

    ALTER TABLE deposit_proofs
      ADD COLUMN ai_attempt integer NOT NULL DEFAULT 0,
      ADD COLUMN ai_block_reason text CHECK (ai_block_reason IN ('budget', 'quota'));
    ALTER TABLE reconciliation_investigations
      ADD COLUMN ai_block_reason text CHECK (ai_block_reason IN ('budget', 'quota'));
    INSERT INTO schema_migrations (version) VALUES ('0011-ai-governance');
  END IF;

END;
$baseline$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DO $baseline$
BEGIN
  RAISE EXCEPTION 'The ClearLedger baseline cannot be rolled back because it may include existing schema and data';
END;
$baseline$;
-- +goose StatementEnd
