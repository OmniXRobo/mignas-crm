-- Appointments with reminders before them, and how a business sends those reminders (ADR 0045).
-- AlterTable
ALTER TABLE "users" ADD COLUMN     "alert_phone_enc" BYTEA;

-- CreateTable
CREATE TABLE "appointments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "manager_id" UUID,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "duration_min" INTEGER NOT NULL DEFAULT 30,
    "customer_time_zone" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "join_url" TEXT,
    "place" TEXT,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "remind_customer" BOOLEAN NOT NULL DEFAULT true,
    "customer_reminder_at" TIMESTAMPTZ(3),
    "customer_reminder_error" TEXT,
    "manager_message_at" TIMESTAMPTZ(3),
    "manager_message_error" TEXT,
    "staff_alerted_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appointment_settings" (
    "organization_id" UUID NOT NULL,
    "lead_minutes" INTEGER NOT NULL DEFAULT 30,
    "customer_template_name" TEXT,
    "customer_template_language" TEXT,
    "manager_template_name" TEXT,
    "manager_template_language" TEXT,
    "manager_channel_account_id" UUID,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "appointment_settings_pkey" PRIMARY KEY ("organization_id")
);

-- CreateIndex
CREATE INDEX "appointments_organization_id_starts_at_idx" ON "appointments"("organization_id", "starts_at");

-- CreateIndex
CREATE INDEX "appointments_conversation_id_starts_at_idx" ON "appointments"("conversation_id", "starts_at");

-- CreateIndex
CREATE INDEX "appointments_status_starts_at_idx" ON "appointments"("status", "starts_at");

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointment_settings" ADD CONSTRAINT "appointment_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

