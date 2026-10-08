-- New chats shared automatically among chosen people per WhatsApp number (ADR 0027).
ALTER TABLE "channel_accounts" ADD COLUMN "auto_assign_user_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];
