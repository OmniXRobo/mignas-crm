-- OmniX sells EA (Expert Advisor) subscriptions only (owner, 2026-10-08: "No need Recruitment,
-- Interviews, Visa, Immigration like those stuffs"). ADR 0031.
-- 1) Recruitment tables go. 2) The seeded roles become Founder, Owner, Admin, Team Leader and
-- Staff; people holding a removed role keep working under the closest new one. 3) Grants for
-- removed modules go, and the seeded roles get the EA-store grants.


-- DropForeignKey
ALTER TABLE "hr_application_events" DROP CONSTRAINT "hr_application_events_application_id_fkey";

-- DropForeignKey
ALTER TABLE "hr_applications" DROP CONSTRAINT "hr_applications_candidate_id_fkey";

-- DropForeignKey
ALTER TABLE "hr_applications" DROP CONSTRAINT "hr_applications_job_id_fkey";

-- DropForeignKey
ALTER TABLE "hr_candidate_files" DROP CONSTRAINT "hr_candidate_files_candidate_id_fkey";

-- DropForeignKey
ALTER TABLE "hr_interview_panel" DROP CONSTRAINT "hr_interview_panel_interview_id_fkey";

-- DropForeignKey
ALTER TABLE "hr_interviews" DROP CONSTRAINT "hr_interviews_application_id_fkey";

-- DropForeignKey
ALTER TABLE "hr_scorecards" DROP CONSTRAINT "hr_scorecards_interview_id_fkey";

-- AlterTable
ALTER TABLE "roles" DROP COLUMN "hr_domain";

-- DropTable
DROP TABLE "hr_application_events";

-- DropTable
DROP TABLE "hr_applications";

-- DropTable
DROP TABLE "hr_candidate_files";

-- DropTable
DROP TABLE "hr_candidates";

-- DropTable
DROP TABLE "hr_interview_panel";

-- DropTable
DROP TABLE "hr_interviews";

-- DropTable
DROP TABLE "hr_jobs";

-- DropTable
DROP TABLE "hr_scorecards";

-- DropEnum
DROP TYPE "HrApplicationOutcome";

-- DropEnum
DROP TYPE "HrCandidateSource";

-- DropEnum
DROP TYPE "HrEmploymentType";

-- DropEnum
DROP TYPE "HrInterviewMode";

-- DropEnum
DROP TYPE "HrInterviewStatus";

-- DropEnum
DROP TYPE "HrJobStatus";

-- DropEnum
DROP TYPE "HrRecommendation";

DROP FUNCTION IF EXISTS app.has_hr_domain();

-- ───── Roles ─────
UPDATE roles SET key = 'team_leader', name = 'Team Leader'
WHERE system AND key = 'sales_manager'
  AND NOT EXISTS (SELECT 1 FROM roles x WHERE x.organization_id = roles.organization_id AND x.key = 'team_leader');

UPDATE roles SET key = 'staff', name = 'Staff'
WHERE system AND key = 'sales_executive'
  AND NOT EXISTS (SELECT 1 FROM roles x WHERE x.organization_id = roles.organization_id AND x.key = 'staff');

-- Holders of removed manager roles become Team Leaders; removed executive roles become Staff.
INSERT INTO user_roles (user_id, role_id, granted_at, granted_by)
SELECT ur.user_id, t.id, ur.granted_at, ur.granted_by
FROM user_roles ur
JOIN roles r ON r.id = ur.role_id
JOIN roles t ON t.organization_id = r.organization_id
 AND t.key = CASE WHEN r.level <= 2 THEN 'team_leader' ELSE 'staff' END
WHERE r.system
  AND r.key IN ('visa_ops_manager', 'immigration_manager', 'bookings_manager', 'finance_manager',
                'hr_manager', 'marketing_manager', 'visa_executive', 'booking_agent', 'recruiter',
                'accountant')
ON CONFLICT DO NOTHING;

DELETE FROM roles
WHERE system
  AND key IN ('visa_ops_manager', 'immigration_manager', 'bookings_manager', 'finance_manager',
              'hr_manager', 'marketing_manager', 'visa_executive', 'booking_agent', 'recruiter',
              'accountant');

-- ───── Grants ─────
DELETE FROM role_permissions
WHERE permission_key NOT IN (
  'user.read', 'user.invite', 'user.update', 'user.offboard', 'role.read', 'role.manage',
  'session.read', 'session.revoke', 'audit_log.read', 'feature_flag.read', 'feature_flag.manage',
  'integration.read', 'integration.manage', 'settings.read', 'settings.manage', 'approval.read',
  'approval.decide', 'impersonation.start', 'api_key.manage', 'data_export.create',
  'conversation.read', 'conversation.reply', 'conversation.assign', 'conversation.export',
  'note.read', 'note.create', 'contact.read', 'contact.update', 'contact.merge', 'contact.delete',
  'lead.read', 'lead.update', 'deal.read', 'deal.update', 'refund.request', 'refund.approve',
  'broadcast.send', 'template.submit', 'automation.edit', 'automation.publish', 'report.read',
  'product.read', 'product.manage', 'license.read', 'license.issue', 'license.revoke',
  'payment.read', 'payment.verify', 'trading_account.read', 'trading_account.manage',
  'ai_agent.manage');

-- Grants added in this release for the seeded roles (the Founder's own roles keep what they have).
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, k.scope::"Scope", false
FROM roles r
JOIN (VALUES
  ('founder', 'conversation.export', 'all'), ('founder', 'product.read', 'all'),
  ('founder', 'product.manage', 'all'), ('founder', 'license.read', 'all'),
  ('founder', 'license.issue', 'all'), ('founder', 'license.revoke', 'all'),
  ('founder', 'payment.read', 'all'), ('founder', 'payment.verify', 'all'),
  ('founder', 'trading_account.read', 'all'), ('founder', 'trading_account.manage', 'all'),
  ('founder', 'ai_agent.manage', 'all'),
  ('owner', 'conversation.export', 'all'), ('owner', 'product.read', 'all'),
  ('owner', 'product.manage', 'all'), ('owner', 'license.read', 'all'),
  ('owner', 'license.issue', 'all'), ('owner', 'license.revoke', 'all'),
  ('owner', 'payment.read', 'all'), ('owner', 'payment.verify', 'all'),
  ('owner', 'trading_account.read', 'all'), ('owner', 'trading_account.manage', 'all'),
  ('owner', 'ai_agent.manage', 'all'),
  ('admin', 'conversation.export', 'all'), ('admin', 'product.read', 'all'),
  ('admin', 'license.read', 'all'), ('admin', 'license.issue', 'all'),
  ('admin', 'payment.read', 'all'), ('admin', 'payment.verify', 'all'),
  ('admin', 'trading_account.read', 'all'), ('admin', 'trading_account.manage', 'all'),
  ('team_leader', 'conversation.export', 'all'), ('team_leader', 'product.read', 'all'),
  ('team_leader', 'license.read', 'department'), ('team_leader', 'payment.read', 'department'),
  ('team_leader', 'trading_account.read', 'department'),
  ('staff', 'conversation.export', 'own'), ('staff', 'product.read', 'all'),
  ('staff', 'license.read', 'own'), ('staff', 'payment.read', 'own'),
  ('staff', 'trading_account.read', 'own')
) AS k(role_key, key, scope) ON k.role_key = r.key
WHERE r.system
ON CONFLICT DO NOTHING;
