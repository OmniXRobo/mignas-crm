-- Consultants' WhatsApp Business app numbers mirrored into the CRM (Meta "coexistence", ADR 0034).
ALTER TABLE "channel_accounts"
  ADD COLUMN "on_business_app" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "owner_user_id" UUID,
  ADD COLUMN "linked_at" TIMESTAMPTZ(3),
  ADD COLUMN "contacts_sync_at" TIMESTAMPTZ(3),
  ADD COLUMN "history_sync_at" TIMESTAMPTZ(3),
  ADD COLUMN "history_progress" INTEGER,
  ADD COLUMN "sync_error" TEXT,
  ADD COLUMN "disconnected_at" TIMESTAMPTZ(3),
  ADD COLUMN "disconnect_reason" TEXT;

-- Partitioned table: the column is added to every monthly partition.
ALTER TABLE "messages" ADD COLUMN "origin" TEXT;

ALTER TABLE "meta_apps" ADD COLUMN "signup_config_id" TEXT;
