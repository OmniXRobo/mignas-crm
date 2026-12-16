-- ADR 0063: company email. Each person connects their own company mailbox (e.g. Hostinger Email);
-- the mail stays on the mail server. Only adds two tables and role grants.

CREATE TABLE mail_servers (
  organization_id UUID NOT NULL,
  imap_host TEXT NOT NULL,
  imap_port INTEGER NOT NULL,
  smtp_host TEXT NOT NULL,
  smtp_port INTEGER NOT NULL,
  smtp_security TEXT NOT NULL,
  domains TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  updated_by UUID,
  updated_at TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT mail_servers_pkey PRIMARY KEY (organization_id),
  CONSTRAINT mail_servers_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations (id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE mail_accounts (
  id UUID NOT NULL,
  organization_id UUID NOT NULL,
  branch_id UUID NOT NULL,
  user_id UUID NOT NULL,
  address TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  password_enc BYTEA NOT NULL,
  signature TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'connected',
  last_error TEXT,
  last_checked_at TIMESTAMPTZ(3),
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(3) NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT mail_accounts_pkey PRIMARY KEY (id),
  CONSTRAINT mail_accounts_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX mail_accounts_user_id_key ON mail_accounts (user_id);
CREATE INDEX mail_accounts_organization_id_idx ON mail_accounts (organization_id);

-- Permissions (only seeded system roles change; roles built by the Founder keep what they have).
-- Everyone: their own mailbox.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, 'email.use', 'own'::"Scope", false
FROM roles r
WHERE r.system AND r.key IN ('staff', 'social_manager', 'marketing_manager', 'sales_manager', 'team_leader', 'department_manager')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, 'email.use', 'all'::"Scope", false
FROM roles r
WHERE r.system AND r.key IN ('admin', 'owner', 'founder')
ON CONFLICT DO NOTHING;
-- The mail server and the list of connected mailboxes.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, 'email.manage', 'all'::"Scope", false
FROM roles r
WHERE r.system AND r.key IN ('admin', 'owner', 'founder')
ON CONFLICT DO NOTHING;
