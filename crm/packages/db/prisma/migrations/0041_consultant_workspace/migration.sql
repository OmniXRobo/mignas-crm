-- ADR 0062: consultant workspace (My WhatsApp, My Leads, follow-ups and tasks, transfers) and
-- social publication formats. Only adds tables, columns and permissions: nothing is removed or
-- rewritten, so customers, leads, chats, connections, content and schedules stay as they are.

-- WhatsApp numbers: the latest "Check connection".
ALTER TABLE channel_accounts
  ADD COLUMN last_check_at TIMESTAMPTZ(3),
  ADD COLUMN last_check_ok BOOLEAN,
  ADD COLUMN last_check_error TEXT;

-- Social publication formats. Existing content keeps "auto" (published by its files, as before).
ALTER TABLE social_contents
  ADD COLUMN post_type TEXT NOT NULL DEFAULT 'auto',
  ADD COLUMN ai_image_size TEXT;
ALTER TABLE social_post_targets
  ADD COLUMN post_type TEXT,
  ADD COLUMN extra_image_keys TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Follow-ups and tasks.
CREATE TABLE staff_tasks (
  id UUID NOT NULL,
  organization_id UUID NOT NULL,
  branch_id UUID NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  notes TEXT,
  due_at TIMESTAMPTZ(3),
  status TEXT NOT NULL DEFAULT 'open',
  priority TEXT NOT NULL DEFAULT 'normal',
  assignee_id UUID NOT NULL,
  department_id UUID,
  contact_id UUID,
  conversation_id UUID,
  lead_intake_id UUID,
  reminded_at TIMESTAMPTZ(3),
  completed_at TIMESTAMPTZ(3),
  completed_by UUID,
  created_by UUID,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(3) NOT NULL,
  deleted_at TIMESTAMPTZ(3),
  version INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT staff_tasks_pkey PRIMARY KEY (id)
);
CREATE INDEX staff_tasks_organization_id_assignee_id_status_due_at_idx
  ON staff_tasks (organization_id, assignee_id, status, due_at);
CREATE INDEX staff_tasks_status_reminded_at_due_at_idx ON staff_tasks (status, reminded_at, due_at);
CREATE INDEX staff_tasks_contact_id_idx ON staff_tasks (contact_id);

-- The bell: chats and leads handed over, follow-ups due.
CREATE TABLE staff_notices (
  id UUID NOT NULL,
  organization_id UUID NOT NULL,
  user_id UUID NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  from_user_id UUID,
  read_at TIMESTAMPTZ(3),
  pushed_at TIMESTAMPTZ(3),
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT staff_notices_pkey PRIMARY KEY (id)
);
CREATE INDEX staff_notices_user_id_created_at_idx ON staff_notices (user_id, created_at DESC);
CREATE INDEX staff_notices_pushed_at_idx ON staff_notices (pushed_at);

-- Permissions (only seeded system roles change; roles built by the Founder keep what they have).
-- Everyone with their own chats: hand them to a colleague, and their own follow-ups and tasks.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'own'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('conversation.transfer'), ('task.read'), ('task.manage')) AS k(key)
WHERE r.system AND r.key IN ('staff', 'social_manager', 'marketing_manager')
ON CONFLICT DO NOTHING;

-- Team leaders and department managers: their department's follow-ups; any chat they can see.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, 'conversation.transfer', 'all'::"Scope", false
FROM roles r
WHERE r.system AND r.key IN ('team_leader', 'department_manager', 'sales_manager', 'admin', 'owner', 'founder')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'department'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('task.read'), ('task.manage')) AS k(key)
WHERE r.system AND r.key IN ('team_leader', 'department_manager')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'all'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('task.read'), ('task.manage')) AS k(key)
WHERE r.system AND r.key IN ('sales_manager', 'admin', 'owner', 'founder')
ON CONFLICT DO NOTHING;
