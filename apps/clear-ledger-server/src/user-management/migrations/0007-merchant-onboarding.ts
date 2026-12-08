export const merchantOnboardingMigration = `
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
`
