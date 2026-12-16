-- ADR 0063: add, change and remove WhatsApp catalogue products from the CRM.
-- Only seeded system roles change; roles built by the Founder keep what they have.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, 'catalog.manage', 'all'::"Scope", false
FROM roles r
WHERE r.system AND r.key IN ('admin', 'owner', 'founder')
ON CONFLICT DO NOTHING;
