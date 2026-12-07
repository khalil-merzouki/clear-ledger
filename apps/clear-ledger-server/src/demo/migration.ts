export const demoMigration = `
ALTER TABLE user_sessions
  ADD COLUMN is_demo boolean NOT NULL DEFAULT false,
  ADD COLUMN demo_role text CHECK (demo_role IN ('agent', 'supervisor', 'admin'));

CREATE TABLE demo_workspaces (
  session_digest text PRIMARY KEY REFERENCES user_sessions(digest) ON DELETE CASCADE,
  merchant_id uuid NOT NULL UNIQUE REFERENCES merchants(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX demo_workspaces_merchant ON demo_workspaces(merchant_id);
`
