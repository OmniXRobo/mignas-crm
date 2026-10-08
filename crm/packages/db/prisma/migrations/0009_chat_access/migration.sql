-- Chats for every staff member (the Founder, 2026-09-27: "Founder, Owners, Admins, Staffs are all
-- can manage Chats. If a client assign to one Staff means that client details can't able to view
-- by other Staffs. But Founder, Owners, and Admin can view.").
--
-- Only the seeded system roles change; roles the Founder built keep what they have. Admins (level 2) see and assign every chat; staff (level 3) see
-- their own chats and the open queue.

INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'all'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('conversation.read'), ('conversation.reply'), ('conversation.assign'),
                   ('note.read'), ('note.create')) AS k(key)
WHERE r.system AND r.level = 2
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'own'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('conversation.read'), ('conversation.reply'), ('note.read'), ('note.create')) AS k(key)
WHERE r.system AND r.level IN (2, 3)
ON CONFLICT DO NOTHING;

-- The department-wide chat grants for managers are now covered by "all".
DELETE FROM role_permissions rp
USING roles r
WHERE rp.role_id = r.id AND r.system AND r.level = 2
  AND rp.permission_key IN ('conversation.read', 'conversation.reply', 'conversation.assign',
                            'note.read', 'note.create')
  AND rp.scope = 'department';
