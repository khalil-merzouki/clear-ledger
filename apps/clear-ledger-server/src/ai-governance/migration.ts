export const aiGovernanceMigration = `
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
`
