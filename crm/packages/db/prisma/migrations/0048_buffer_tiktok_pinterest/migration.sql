-- TikTok and Pinterest publishing through Buffer (ADR 0071). Additive only: a new platform value
-- and two columns; existing accounts, posts and channels are unchanged.
-- Rollback: docs/integrations/x-buffer.md ("Rollback").

-- AlterEnum
ALTER TYPE "SocialPlatform" ADD VALUE 'pinterest';

-- AlterTable
ALTER TABLE "social_buffer_channels" ADD COLUMN     "boards" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "default_board_id" TEXT;
