export const userManagementMigration = `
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
`
