export const merchantConfigurationMigration = `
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
`

// Include the active flag in these references so the invariants also hold for
// database writes outside the configuration service.
export const activeReceivingAccountMigration = `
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
`

export const currencyReceivingAccountMigration = `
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
`
