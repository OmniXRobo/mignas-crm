-- Who assigned a chat to whom, and when (owner, 2026-10-08, items 11-12; ADR 0032).
-- CreateTable
CREATE TABLE "conversation_assignments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "from_user_id" UUID,
    "to_user_id" UUID,
    "by_user_id" UUID,
    "method" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversation_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "conversation_assignments_conversation_id_created_at_idx" ON "conversation_assignments"("conversation_id", "created_at");

-- AddForeignKey
ALTER TABLE "conversation_assignments" ADD CONSTRAINT "conversation_assignments_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

