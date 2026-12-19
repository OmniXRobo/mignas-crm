-- ADR 0067: lead register import and export. Expand only: adds nullable columns, one table and
-- role grants. No existing row is changed or removed.

-- The client's email, encrypted, with a hash for finding the same person again.
ALTER TABLE contacts ADD COLUMN email_enc BYTEA;
ALTER TABLE contacts ADD COLUMN email_hash TEXT;
CREATE INDEX contacts_organization_id_email_hash_idx ON contacts (organization_id, email_hash);

-- The lead's own date from the register, apart from when it came into the CRM.
ALTER TABLE lead_intakes ADD COLUMN lead_date DATE;
ALTER TABLE lead_intakes ADD COLUMN import_id UUID;
CREATE INDEX lead_intakes_import_id_idx ON lead_intakes (import_id);
CREATE INDEX lead_intakes_organization_id_lead_date_idx ON lead_intakes (organization_id, lead_date);

CREATE TABLE lead_imports (
  id UUID NOT NULL,
  organization_id UUID NOT NULL,
  branch_id UUID NOT NULL,
  file_name TEXT NOT NULL,
  file_kind TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  uploaded_by UUID NOT NULL,
  consultant_id UUID,
  status TEXT NOT NULL DEFAULT 'draft',
  rows_enc BYTEA,
  settings JSONB NOT NULL DEFAULT '{}',
  total INTEGER NOT NULL DEFAULT 0,
  imported INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  separate INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  failed_enc BYTEA,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMPTZ(3),
  CONSTRAINT lead_imports_pkey PRIMARY KEY (id),
  CONSTRAINT lead_imports_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations (id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX lead_imports_organization_id_created_at_idx ON lead_imports (organization_id, created_at DESC);
CREATE INDEX lead_imports_organization_id_file_hash_idx ON lead_imports (organization_id, file_hash);

-- Permissions (only seeded system roles change; roles built by the Founder keep what they have).
-- Import a register: team leaders and department managers for their department's consultants.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, p.key, 'department'::"Scope", false
FROM roles r CROSS JOIN (VALUES ('lead.import'), ('lead.export')) AS p(key)
WHERE r.system AND r.key IN ('team_leader', 'department_manager')
ON CONFLICT DO NOTHING;
-- Admins, sales managers, Owners and the Founder: any consultant, every lead.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, p.key, 'all'::"Scope", false
FROM roles r CROSS JOIN (VALUES ('lead.import'), ('lead.export')) AS p(key)
WHERE r.system AND r.key IN ('admin', 'sales_manager', 'owner', 'founder')
ON CONFLICT DO NOTHING;
-- Consultants: download their own leads (a manager can take this away in the role editor).
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, 'lead.export', 'own'::"Scope", false
FROM roles r
WHERE r.system AND r.key = 'staff'
ON CONFLICT DO NOTHING;
