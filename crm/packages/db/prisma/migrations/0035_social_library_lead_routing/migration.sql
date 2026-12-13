-- Social media library, scheduling and publishing (ADR 0051) and intelligent lead assignment
-- (ADR 0052). Additive only: new tables, new nullable columns, new permissions and roles. No
-- existing row is changed or deleted.

-- AlterTable
ALTER TABLE "social_post_targets" ADD COLUMN     "video_key" TEXT;

-- AlterTable
ALTER TABLE "social_posts" ADD COLUMN     "content_id" UUID,
ADD COLUMN     "schedule_id" UUID,
ADD COLUMN     "slot_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "social_contents" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "caption" TEXT NOT NULL DEFAULT '',
    "hashtags" TEXT NOT NULL DEFAULT '',
    "link_url" TEXT,
    "whatsapp_url" TEXT,
    "brand" TEXT,
    "department_id" UUID,
    "category" TEXT,
    "campaign" TEXT,
    "is_template" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "publish_count" INTEGER NOT NULL DEFAULT 0,
    "last_published_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "social_contents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_media_files" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "content_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "position" INTEGER NOT NULL DEFAULT 0,
    "cuts" JSONB NOT NULL DEFAULT '{}',
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_media_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_destinations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "brand" TEXT,
    "notes" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "social_destinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_publishing_groups" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "account_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "destination_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "social_publishing_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_schedules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "content_id" UUID NOT NULL,
    "name" TEXT,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "account_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "destination_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "group_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "time_zone" TEXT NOT NULL DEFAULT 'Asia/Dubai',
    "start_at" TIMESTAMPTZ(3),
    "recurrence" JSONB,
    "captions" JSONB NOT NULL DEFAULT '[]',
    "run_count" INTEGER NOT NULL DEFAULT 0,
    "next_run_at" TIMESTAMPTZ(3),
    "last_run_at" TIMESTAMPTZ(3),
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "social_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_manual_tasks" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "destination_id" UUID,
    "kind" TEXT NOT NULL,
    "destination_name" TEXT NOT NULL,
    "destination_url" TEXT,
    "reason" TEXT NOT NULL,
    "caption" TEXT NOT NULL DEFAULT '',
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "notified_at" TIMESTAMPTZ(3),
    "done_by" UUID,
    "done_at" TIMESTAMPTZ(3),
    "posted_url" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "social_manual_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_routing_rules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "stage" TEXT NOT NULL,
    "conditions" JSONB NOT NULL,
    "actions" JSONB NOT NULL,
    "match_count" INTEGER NOT NULL DEFAULT 0,
    "last_matched_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "lead_routing_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_pools" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "department_id" UUID,
    "method" TEXT NOT NULL DEFAULT 'round_robin',
    "members" JSONB NOT NULL DEFAULT '[]',
    "only_available" BOOLEAN NOT NULL DEFAULT true,
    "require_signed_in" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "rr_state" JSONB NOT NULL DEFAULT '{}',
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "lead_pools_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_escalation_rules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "pool_id" UUID,
    "response_minutes" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "supervisor_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "max_reassignments" INTEGER NOT NULL DEFAULT 2,
    "working_hours_only" BOOLEAN NOT NULL DEFAULT false,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "lead_escalation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_intakes" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "source_ref" TEXT NOT NULL,
    "contact_id" UUID,
    "conversation_id" UUID,
    "channel_account_id" UUID,
    "facts" JSONB NOT NULL DEFAULT '{}',
    "details_enc" BYTEA,
    "email_hash" TEXT,
    "phone_hash" TEXT,
    "status" TEXT NOT NULL,
    "repeat_of_id" UUID,
    "rule_id" UUID,
    "rule_name" TEXT,
    "stage" TEXT,
    "method" TEXT,
    "pool_id" UUID,
    "department_id" UUID,
    "assignee_id" UUID,
    "category" TEXT,
    "priority" TEXT,
    "reason" TEXT,
    "assigned_at" TIMESTAMPTZ(3),
    "first_response_at" TIMESTAMPTZ(3),
    "escalations" INTEGER NOT NULL DEFAULT 0,
    "last_escalated_at" TIMESTAMPTZ(3),
    "past_assignee_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "notify_user_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "notify_kind" TEXT,
    "notified_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lead_intakes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_assignment_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "intake_id" UUID,
    "conversation_id" UUID,
    "from_user_id" UUID,
    "to_user_id" UUID,
    "by_user_id" UUID,
    "method" TEXT NOT NULL,
    "reason" TEXT,
    "rule_id" UUID,
    "rule_name" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_assignment_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_intake_keys" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "last_used_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "lead_intake_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meta_ad_catalog" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "campaign_id" TEXT,
    "adset_id" TEXT,
    "ad_account_id" TEXT,
    "status" TEXT,
    "synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "meta_ad_catalog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "social_contents_organization_id_updated_at_idx" ON "social_contents"("organization_id", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "social_media_files_content_id_position_idx" ON "social_media_files"("content_id", "position");

-- CreateIndex
CREATE INDEX "social_destinations_organization_id_idx" ON "social_destinations"("organization_id");

-- CreateIndex
CREATE INDEX "social_publishing_groups_organization_id_idx" ON "social_publishing_groups"("organization_id");

-- CreateIndex
CREATE INDEX "social_schedules_status_next_run_at_idx" ON "social_schedules"("status", "next_run_at");

-- CreateIndex
CREATE INDEX "social_schedules_organization_id_created_at_idx" ON "social_schedules"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "social_manual_tasks_organization_id_status_due_at_idx" ON "social_manual_tasks"("organization_id", "status", "due_at");

-- CreateIndex
CREATE INDEX "social_manual_tasks_notified_at_due_at_idx" ON "social_manual_tasks"("notified_at", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "social_manual_tasks_post_id_destination_id_key" ON "social_manual_tasks"("post_id", "destination_id");

-- CreateIndex
CREATE INDEX "lead_routing_rules_organization_id_enabled_stage_priority_idx" ON "lead_routing_rules"("organization_id", "enabled", "stage", "priority");

-- CreateIndex
CREATE INDEX "lead_pools_organization_id_idx" ON "lead_pools"("organization_id");

-- CreateIndex
CREATE INDEX "lead_escalation_rules_organization_id_idx" ON "lead_escalation_rules"("organization_id");

-- CreateIndex
CREATE INDEX "lead_intakes_organization_id_created_at_idx" ON "lead_intakes"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "lead_intakes_organization_id_status_idx" ON "lead_intakes"("organization_id", "status");

-- CreateIndex
CREATE INDEX "lead_intakes_status_first_response_at_assigned_at_idx" ON "lead_intakes"("status", "first_response_at", "assigned_at");

-- CreateIndex
CREATE INDEX "lead_intakes_conversation_id_idx" ON "lead_intakes"("conversation_id");

-- CreateIndex
CREATE INDEX "lead_intakes_organization_id_phone_hash_idx" ON "lead_intakes"("organization_id", "phone_hash");

-- CreateIndex
CREATE INDEX "lead_intakes_organization_id_email_hash_idx" ON "lead_intakes"("organization_id", "email_hash");

-- CreateIndex
CREATE INDEX "lead_intakes_notified_at_idx" ON "lead_intakes"("notified_at");

-- CreateIndex
CREATE UNIQUE INDEX "lead_intakes_organization_id_source_source_ref_key" ON "lead_intakes"("organization_id", "source", "source_ref");

-- CreateIndex
CREATE INDEX "lead_assignment_events_organization_id_created_at_idx" ON "lead_assignment_events"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "lead_assignment_events_intake_id_created_at_idx" ON "lead_assignment_events"("intake_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "lead_intake_keys_key_hash_key" ON "lead_intake_keys"("key_hash");

-- CreateIndex
CREATE INDEX "lead_intake_keys_organization_id_idx" ON "lead_intake_keys"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "meta_ad_catalog_organization_id_kind_external_id_key" ON "meta_ad_catalog"("organization_id", "kind", "external_id");

-- CreateIndex
CREATE INDEX "social_posts_content_id_idx" ON "social_posts"("content_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_posts_schedule_id_slot_at_key" ON "social_posts"("schedule_id", "slot_at");

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_content_id_fkey" FOREIGN KEY ("content_id") REFERENCES "social_contents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "social_schedules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_contents" ADD CONSTRAINT "social_contents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_media_files" ADD CONSTRAINT "social_media_files_content_id_fkey" FOREIGN KEY ("content_id") REFERENCES "social_contents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_schedules" ADD CONSTRAINT "social_schedules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_schedules" ADD CONSTRAINT "social_schedules_content_id_fkey" FOREIGN KEY ("content_id") REFERENCES "social_contents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_manual_tasks" ADD CONSTRAINT "social_manual_tasks_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "social_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_routing_rules" ADD CONSTRAINT "lead_routing_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_pools" ADD CONSTRAINT "lead_pools_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_intakes" ADD CONSTRAINT "lead_intakes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Permissions (only seeded system roles change; roles built by the Founder keep what they have).
-- Team leaders: the lead dashboard and manual assignment for their department.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'department'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('lead_routing.read'), ('lead_routing.assign')) AS k(key)
WHERE r.system AND r.key = 'team_leader'
ON CONFLICT DO NOTHING;

-- Admins, Owners and the Founder: everything in lead automation.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'all'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('lead_routing.read'), ('lead_routing.manage'), ('lead_routing.assign')) AS k(key)
WHERE r.system AND r.key IN ('founder', 'owner', 'admin')
ON CONFLICT DO NOTHING;

-- New system roles in every organisation (level 2, managed by Owners and the Founder).
INSERT INTO roles (id, organization_id, key, name, level, department_key, system, created_at, updated_at)
SELECT gen_random_uuid(), o.id, v.key, v.name, 2, v.dept, true, now(), now()
FROM organizations o
CROSS JOIN (VALUES ('marketing_manager', 'Marketing Manager', 'marketing'),
                   ('sales_manager', 'Sales Manager', 'sales'),
                   ('department_manager', 'Department Manager', 'sales')) AS v(key, name, dept)
ON CONFLICT DO NOTHING;

-- Everyone's base: own chats, notes, sessions, social inbox and attendance.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, k.scope::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('conversation.read', 'own'), ('conversation.reply', 'own'),
                   ('conversation.export', 'own'), ('note.read', 'own'), ('note.create', 'own'),
                   ('session.read', 'own'), ('session.revoke', 'own'), ('product.read', 'all'),
                   ('social_inbox.read', 'own'), ('social_inbox.reply', 'own'),
                   ('attendance.record', 'own'), ('attendance.read', 'own')) AS k(key, scope)
WHERE r.system AND r.key IN ('marketing_manager', 'sales_manager', 'department_manager')
ON CONFLICT DO NOTHING;

-- Marketing Manager: social publishing and approvals, campaign mapping, the lead dashboard.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'all'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('social_inbox.read'), ('social_inbox.reply'), ('social_inbox.assign'),
                   ('social_account.manage'), ('social_post.create'), ('social_post.approve'),
                   ('report.read'), ('lead_routing.read'), ('lead_routing.manage')) AS k(key)
WHERE r.system AND r.key = 'marketing_manager'
ON CONFLICT DO NOTHING;

-- Sales Manager: every chat and lead, rules, teams and manual overrides.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'all'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('conversation.read'), ('conversation.reply'), ('conversation.assign'),
                   ('conversation.export'), ('note.read'), ('note.create'), ('contact.read'),
                   ('contact.update'), ('lead.read'), ('lead.update'), ('deal.read'),
                   ('deal.update'), ('user.read'), ('report.read'), ('settings.read'),
                   ('attendance.read'), ('lead_routing.read'), ('lead_routing.manage'),
                   ('lead_routing.assign')) AS k(key)
WHERE r.system AND r.key = 'sales_manager'
ON CONFLICT DO NOTHING;

-- Department Manager: a team leader's grants (copied from the system team leader role).
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT dm.id, tp.permission_key, tp.scope, tp.approval
FROM roles dm
JOIN roles tl ON tl.organization_id = dm.organization_id AND tl.system AND tl.key = 'team_leader'
JOIN role_permissions tp ON tp.role_id = tl.id
WHERE dm.system AND dm.key = 'department_manager'
ON CONFLICT DO NOTHING;
