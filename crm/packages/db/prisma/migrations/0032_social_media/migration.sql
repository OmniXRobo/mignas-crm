-- Social media inbox and AI posting (ADR 0047): connected accounts, DMs and comments in one inbox
-- shared by one or more consultants, and AI-drafted posts that people approve before they publish.

-- CreateEnum
CREATE TYPE "SocialPlatform" AS ENUM ('facebook', 'instagram', 'tiktok', 'snapchat', 'youtube', 'linkedin', 'x');

-- CreateTable
CREATE TABLE "social_oauth_apps" (
    "organization_id" UUID NOT NULL,
    "platform" "SocialPlatform" NOT NULL,
    "client_id" TEXT NOT NULL,
    "secret_enc" BYTEA NOT NULL,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "social_oauth_apps_pkey" PRIMARY KEY ("organization_id","platform")
);

-- CreateTable
CREATE TABLE "social_accounts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "platform" "SocialPlatform" NOT NULL,
    "external_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "handle" TEXT,
    "picture_url" TEXT,
    "parent_id" UUID,
    "credentials_enc" BYTEA,
    "token_expires_at" TIMESTAMPTZ(3),
    "settings" JSONB NOT NULL DEFAULT '{}',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "subscribed_at" TIMESTAMPTZ(3),
    "last_polled_at" TIMESTAMPTZ(3),
    "poll_state" JSONB NOT NULL DEFAULT '{}',
    "last_error" TEXT,
    "last_error_at" TIMESTAMPTZ(3),
    "connected_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_threads" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "post_external_id" TEXT,
    "post_url" TEXT,
    "post_preview" TEXT,
    "participant_id" TEXT,
    "participant_name" TEXT,
    "participant_handle" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "assignee_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "last_message_at" TIMESTAMPTZ(3),
    "last_inbound_at" TIMESTAMPTZ(3),
    "last_preview" TEXT,
    "last_direction" TEXT,
    "unread_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "social_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_messages" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "thread_id" UUID NOT NULL,
    "direction" TEXT NOT NULL,
    "external_id" TEXT,
    "author_name" TEXT,
    "text" TEXT NOT NULL DEFAULT '',
    "media" JSONB NOT NULL DEFAULT '[]',
    "sent_by_user_id" UUID,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "sent_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_posts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'generating',
    "source" TEXT NOT NULL DEFAULT 'manual',
    "plan_id" UUID,
    "brief" TEXT NOT NULL,
    "caption" TEXT,
    "image_prompt" TEXT,
    "with_image" BOOLEAN NOT NULL DEFAULT true,
    "scheduled_for" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "notified_at" TIMESTAMPTZ(3),
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "reject_reason" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "social_posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_post_targets" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "platform" "SocialPlatform" NOT NULL,
    "caption" TEXT NOT NULL DEFAULT '',
    "image_key" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "external_id" TEXT,
    "url" TEXT,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "public_token" TEXT,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "social_post_targets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_plans" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "weekdays" INTEGER[],
    "time_of_day" TEXT NOT NULL,
    "time_zone" TEXT NOT NULL,
    "account_ids" UUID[],
    "topics" TEXT[],
    "next_topic" INTEGER NOT NULL DEFAULT 0,
    "with_image" BOOLEAN NOT NULL DEFAULT true,
    "last_slot_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "social_plans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "social_accounts_platform_external_id_idx" ON "social_accounts"("platform", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_organization_id_platform_external_id_key" ON "social_accounts"("organization_id", "platform", "external_id");

-- CreateIndex
CREATE INDEX "social_threads_organization_id_last_message_at_idx" ON "social_threads"("organization_id", "last_message_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "social_threads_account_id_kind_external_id_key" ON "social_threads"("account_id", "kind", "external_id");

-- CreateIndex
CREATE INDEX "social_messages_thread_id_sent_at_idx" ON "social_messages"("thread_id", "sent_at");

-- CreateIndex
CREATE UNIQUE INDEX "social_messages_thread_id_external_id_key" ON "social_messages"("thread_id", "external_id");

-- CreateIndex
CREATE INDEX "social_posts_organization_id_scheduled_for_idx" ON "social_posts"("organization_id", "scheduled_for");

-- CreateIndex
CREATE INDEX "social_posts_status_scheduled_for_idx" ON "social_posts"("status", "scheduled_for");

-- CreateIndex
CREATE UNIQUE INDEX "social_post_targets_public_token_key" ON "social_post_targets"("public_token");

-- CreateIndex
CREATE UNIQUE INDEX "social_post_targets_post_id_account_id_key" ON "social_post_targets"("post_id", "account_id");

-- CreateIndex
CREATE INDEX "social_plans_organization_id_idx" ON "social_plans"("organization_id");

-- AddForeignKey
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_threads" ADD CONSTRAINT "social_threads_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "social_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_messages" ADD CONSTRAINT "social_messages_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "social_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "social_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_post_targets" ADD CONSTRAINT "social_post_targets_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "social_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_post_targets" ADD CONSTRAINT "social_post_targets_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "social_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_plans" ADD CONSTRAINT "social_plans_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Permissions (only the seeded system roles change; roles the Founder built keep what they have).
-- Staff see and answer only the social chats assigned to them; Admins and Team Leaders see, answer
-- and hand out every one. Admins (and Owners and the Founder, who hold every key) connect
-- accounts and approve posts.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'own'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('social_inbox.read'), ('social_inbox.reply')) AS k(key)
WHERE r.system AND r.key IN ('admin', 'team_leader', 'staff')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'all'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('social_inbox.read'), ('social_inbox.reply'), ('social_inbox.assign')) AS k(key)
WHERE r.system AND r.key IN ('admin', 'team_leader')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'all'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('social_account.manage'), ('social_post.create'), ('social_post.approve')) AS k(key)
WHERE r.system AND r.key = 'admin'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'all'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('social_inbox.read'), ('social_inbox.reply'), ('social_inbox.assign'),
                   ('social_account.manage'), ('social_post.create'), ('social_post.approve')) AS k(key)
WHERE r.system AND r.key IN ('founder', 'owner')
ON CONFLICT DO NOTHING;

-- The new Social Media Manager role (level 3, so Admins can give it), in every organisation.
INSERT INTO roles (id, organization_id, key, name, level, department_key, system, created_at, updated_at)
SELECT gen_random_uuid(), o.id, 'social_manager', 'Social Media Manager', 3, 'marketing', true, now(), now()
FROM organizations o
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, k.scope::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('conversation.read', 'own'), ('conversation.reply', 'own'),
                   ('conversation.export', 'own'), ('note.read', 'own'), ('note.create', 'own'),
                   ('session.read', 'own'), ('session.revoke', 'own'), ('product.read', 'all'),
                   ('social_inbox.read', 'own'), ('social_inbox.reply', 'own'),
                   ('social_inbox.read', 'all'), ('social_inbox.reply', 'all'),
                   ('social_inbox.assign', 'all'), ('social_account.manage', 'all'),
                   ('social_post.create', 'all'), ('social_post.approve', 'all')) AS k(key, scope)
WHERE r.system AND r.key = 'social_manager'
ON CONFLICT DO NOTHING;
