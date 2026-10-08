-- Click-to-WhatsApp ads customers came from, and who their new chats go to (ADR 0028).
CREATE TABLE "ad_sources" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "channel_account_id" UUID NOT NULL,
    "source_id" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "headline" TEXT,
    "body" TEXT,
    "source_url" TEXT,
    "media_type" TEXT,
    "thumbnail_url" TEXT,
    "assign_user_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "ad_sources_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ad_sources_channel_account_id_source_id_key" ON "ad_sources"("channel_account_id", "source_id");
CREATE INDEX "ad_sources_organization_id_last_seen_at_idx" ON "ad_sources"("organization_id", "last_seen_at" DESC);
ALTER TABLE "ad_sources" ADD CONSTRAINT "ad_sources_channel_account_id_fkey" FOREIGN KEY ("channel_account_id") REFERENCES "channel_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "conversations" ADD COLUMN "ad_source_id" UUID, ADD COLUMN "ad_at" TIMESTAMPTZ(3);
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_ad_source_id_fkey" FOREIGN KEY ("ad_source_id") REFERENCES "ad_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;
