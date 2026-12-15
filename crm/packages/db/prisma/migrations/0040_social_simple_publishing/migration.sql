-- Simplified social publishing (ADR 0061): why a schedule's run could not be prepared, photos for
-- chosen platforms only, and a log of AI usage for the AI settings screen. Additive only.
ALTER TABLE "social_schedules" ADD COLUMN "last_error" TEXT;

ALTER TABLE "social_media_files" ADD COLUMN "platforms" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "social_ai_usage" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "images" INTEGER NOT NULL DEFAULT 0,
    "cost_micros" INTEGER,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_ai_usage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "social_ai_usage_organization_id_created_at_idx" ON "social_ai_usage"("organization_id", "created_at" DESC);
