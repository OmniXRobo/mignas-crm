-- ADR 0072: API keys for connected apps. Expand only: one new table.
CREATE TABLE api_keys (
  id UUID NOT NULL,
  organization_id UUID NOT NULL,
  branch_id UUID NOT NULL,
  name TEXT NOT NULL,
  -- SHA-256 of the key; the key itself is shown once and never stored.
  key_hash TEXT NOT NULL,
  hint TEXT NOT NULL,
  access TEXT[] NOT NULL,
  acts_as_user_id UUID NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at TIMESTAMPTZ(3),
  revoked_at TIMESTAMPTZ(3),
  revoked_by UUID,
  CONSTRAINT api_keys_pkey PRIMARY KEY (id),
  CONSTRAINT api_keys_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT api_keys_acts_as_user_id_fkey FOREIGN KEY (acts_as_user_id)
    REFERENCES users (id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX api_keys_key_hash_key ON api_keys (key_hash);
CREATE INDEX api_keys_organization_id_created_at_idx ON api_keys (organization_id, created_at DESC);
