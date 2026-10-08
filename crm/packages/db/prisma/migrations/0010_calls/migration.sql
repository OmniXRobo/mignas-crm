-- CreateEnum
CREATE TYPE "CallDirection" AS ENUM ('inbound', 'outbound');

-- CreateEnum
CREATE TYPE "CallStatus" AS ENUM ('ringing', 'connecting', 'in_progress', 'completed', 'missed', 'rejected', 'failed');

-- AlterTable
ALTER TABLE "channel_accounts" ADD COLUMN     "calling_enabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "calls" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "channel_account_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "external_id" TEXT,
    "direction" "CallDirection" NOT NULL,
    "status" "CallStatus" NOT NULL DEFAULT 'ringing',
    "remote_sdp" TEXT,
    "handled_by_id" UUID,
    "answered_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "duration_sec" INTEGER,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "calls_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "calls_organization_id_status_created_at_idx" ON "calls"("organization_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "calls_conversation_id_created_at_idx" ON "calls"("conversation_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "calls_channel_account_id_external_id_key" ON "calls"("channel_account_id", "external_id");

-- AddForeignKey
ALTER TABLE "calls" ADD CONSTRAINT "calls_channel_account_id_fkey" FOREIGN KEY ("channel_account_id") REFERENCES "channel_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calls" ADD CONSTRAINT "calls_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

