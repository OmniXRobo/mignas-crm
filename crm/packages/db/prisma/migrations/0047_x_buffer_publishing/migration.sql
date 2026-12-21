-- X publishing through Buffer (ADR 0070). Additive only: new columns have defaults that keep
-- every existing account on its direct API and every existing post and schedule unchanged.
-- Rollback: docs/integrations/x-buffer.md ("Rollback").

-- AlterTable
ALTER TABLE "social_accounts" ADD COLUMN     "publish_via" TEXT NOT NULL DEFAULT 'direct';

-- AlterTable
ALTER TABLE "social_posts" ADD COLUMN     "provider_options" JSONB;

-- AlterTable
ALTER TABLE "social_schedules" ADD COLUMN     "provider_options" JSONB;

-- CreateTable
CREATE TABLE "social_buffer_integrations" (
    "organization_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "api_key_enc" BYTEA,
    "key_hint" TEXT,
    "key_expires_at" TIMESTAMPTZ(3),
    "buffer_account_id" TEXT,
    "buffer_account_name" TEXT,
    "buffer_org_id" TEXT,
    "buffer_org_name" TEXT,
    "status" TEXT NOT NULL DEFAULT 'not_configured',
    "status_message" TEXT,
    "last_tested_at" TIMESTAMPTZ(3),
    "channels_fetched_at" TIMESTAMPTZ(3),
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "paused_reason" TEXT,
    "blocked_until" TIMESTAMPTZ(3),
    "blocked_reason" TEXT,
    "limits" JSONB NOT NULL DEFAULT '{}',
    "free_plan_protection" BOOLEAN NOT NULL DEFAULT true,
    "provider_limits" JSONB NOT NULL DEFAULT '{}',
    "alert_state" JSONB NOT NULL DEFAULT '{}',
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "social_buffer_integrations_pkey" PRIMARY KEY ("organization_id")
);

-- CreateTable
CREATE TABLE "social_buffer_channels" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "channel_id" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "display_name" TEXT,
    "avatar" TEXT,
    "is_disconnected" BOOLEAN NOT NULL DEFAULT false,
    "is_locked" BOOLEAN NOT NULL DEFAULT false,
    "is_queue_paused" BOOLEAN NOT NULL DEFAULT false,
    "authorized" BOOLEAN NOT NULL DEFAULT false,
    "account_id" UUID,
    "allowed_user_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "remote_pending" INTEGER,
    "remote_counted_at" TIMESTAMPTZ(3),
    "fetched_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "social_buffer_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_buffer_jobs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "target_id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "channel_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'waiting_for_buffer',
    "mode" TEXT NOT NULL DEFAULT 'exact',
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "buffer_due_at" TIMESTAMPTZ(3),
    "content_hash" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "thread" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "asset_ids" JSONB NOT NULL DEFAULT '[]',
    "buffer_post_id" TEXT,
    "external_url" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "checks" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "next_check_at" TIMESTAMPTZ(3),
    "reconcile" BOOLEAN NOT NULL DEFAULT false,
    "attempt_started_at" TIMESTAMPTZ(3),
    "submitted_at" TIMESTAMPTZ(3),
    "published_at" TIMESTAMPTZ(3),
    "note" TEXT,
    "delayed" BOOLEAN NOT NULL DEFAULT false,
    "last_error" TEXT,
    "error_code" TEXT,
    "reviewed_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "social_buffer_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_buffer_requests" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "operation" TEXT NOT NULL,
    "essential" BOOLEAN NOT NULL DEFAULT true,
    "outcome" TEXT NOT NULL,
    "http_status" INTEGER,
    "duration_ms" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "job_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_buffer_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "social_buffer_channels_account_id_key" ON "social_buffer_channels"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_buffer_channels_organization_id_channel_id_key" ON "social_buffer_channels"("organization_id", "channel_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_buffer_jobs_target_id_key" ON "social_buffer_jobs"("target_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_buffer_jobs_buffer_post_id_key" ON "social_buffer_jobs"("buffer_post_id");

-- CreateIndex
CREATE INDEX "social_buffer_jobs_organization_id_status_next_attempt_at_idx" ON "social_buffer_jobs"("organization_id", "status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "social_buffer_jobs_status_next_check_at_idx" ON "social_buffer_jobs"("status", "next_check_at");

-- CreateIndex
CREATE INDEX "social_buffer_jobs_channel_id_content_hash_idx" ON "social_buffer_jobs"("channel_id", "content_hash");

-- CreateIndex
CREATE INDEX "social_buffer_jobs_organization_id_due_at_idx" ON "social_buffer_jobs"("organization_id", "due_at");

-- CreateIndex
CREATE INDEX "social_buffer_requests_organization_id_created_at_idx" ON "social_buffer_requests"("organization_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "social_buffer_jobs" ADD CONSTRAINT "social_buffer_jobs_target_id_fkey" FOREIGN KEY ("target_id") REFERENCES "social_post_targets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

