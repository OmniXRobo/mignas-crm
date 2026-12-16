-- ADR 0064: brokerage pipeline stages, the client's deal and a history of status changes for the
-- consultant report. Only adds columns and a table: no client, status or chat is removed.

-- Each status gets a stage. Existing lists are read by name and the old "closed" tick: a closed
-- status named like lost/not interested/cancelled is lost, any other closed one is won, and an
-- open one named like signed/contract/mandate is signed. Managers can change any of them later.
ALTER TABLE client_statuses ADD COLUMN stage TEXT NOT NULL DEFAULT 'open';
UPDATE client_statuses SET stage = CASE
  WHEN closed AND (
    name ILIKE '%lost%' OR name ILIKE '%not interested%' OR name ILIKE '%cancel%'
    OR name ILIKE '%reject%' OR name ILIKE '%dead%' OR name ILIKE '%junk%' OR name ILIKE '%spam%'
    OR name ILIKE '%no answer%' OR name ILIKE '%unqualified%'
  ) THEN 'lost'
  WHEN closed THEN 'won'
  WHEN name ILIKE '%sign%' OR name ILIKE '%contract%' OR name ILIKE '%mandate%'
    OR name ILIKE '%agreement%' OR name ILIKE '%due diligence%' THEN 'signed'
  ELSE 'open'
END;

-- The client's deal.
ALTER TABLE contacts
  ADD COLUMN deal_side TEXT,
  ADD COLUMN deal_value_minor BIGINT,
  ADD COLUMN deal_currency CHAR(3),
  ADD COLUMN commission_minor BIGINT;

-- Status history.
CREATE TABLE client_status_changes (
  id UUID NOT NULL,
  organization_id UUID NOT NULL,
  contact_id UUID NOT NULL,
  from_status_id UUID,
  to_status_id UUID,
  to_stage TEXT,
  consultant_id UUID,
  changed_by UUID,
  changed_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT client_status_changes_pkey PRIMARY KEY (id),
  CONSTRAINT client_status_changes_contact_id_fkey FOREIGN KEY (contact_id)
    REFERENCES contacts (id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX client_status_changes_organization_id_changed_at_idx
  ON client_status_changes (organization_id, changed_at);
CREATE INDEX client_status_changes_consultant_id_changed_at_idx
  ON client_status_changes (consultant_id, changed_at);
CREATE INDEX client_status_changes_contact_id_changed_at_idx
  ON client_status_changes (contact_id, changed_at);

-- Start the history from today's statuses: one row per client with a status, dated when it was
-- set and credited to whoever holds the client's latest chat.
INSERT INTO client_status_changes
  (id, organization_id, contact_id, from_status_id, to_status_id, to_stage, consultant_id, changed_at)
SELECT gen_random_uuid(), c.organization_id, c.id, NULL, c.status_id, s.stage,
  (SELECT v.assignee_id FROM conversations v WHERE v.contact_id = c.id
    ORDER BY v.last_message_at DESC NULLS LAST LIMIT 1),
  COALESCE(c.status_changed_at, c.updated_at)
FROM contacts c
JOIN client_statuses s ON s.id = c.status_id AND s.deleted_at IS NULL
WHERE c.deleted_at IS NULL;
