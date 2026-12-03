-- Meta Instant Form leads: connected Pages, forms with who gets their leads, and the leads (ADR 0041).
-- CreateTable
CREATE TABLE "lead_pages" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "page_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "access_token_enc" BYTEA,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "subscribed_at" TIMESTAMPTZ(3),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lead_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_forms" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_page_id" UUID NOT NULL,
    "form_id" TEXT NOT NULL,
    "name" TEXT,
    "channel_account_id" UUID,
    "assign_user_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "lead_count" INTEGER NOT NULL DEFAULT 0,
    "last_lead_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lead_forms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leads" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_page_id" UUID NOT NULL,
    "leadgen_id" TEXT NOT NULL,
    "form_id" TEXT NOT NULL,
    "ad_id" TEXT,
    "submitted_at" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "fields_enc" BYTEA,
    "contact_id" UUID,
    "conversation_id" UUID,
    "assignee_id" UUID,
    "filed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "leads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lead_pages_page_id_idx" ON "lead_pages"("page_id");

-- CreateIndex
CREATE UNIQUE INDEX "lead_pages_organization_id_page_id_key" ON "lead_pages"("organization_id", "page_id");

-- CreateIndex
CREATE UNIQUE INDEX "lead_forms_organization_id_form_id_key" ON "lead_forms"("organization_id", "form_id");

-- CreateIndex
CREATE INDEX "leads_status_updated_at_idx" ON "leads"("status", "updated_at");

-- CreateIndex
CREATE INDEX "leads_organization_id_submitted_at_idx" ON "leads"("organization_id", "submitted_at" DESC);

-- CreateIndex
CREATE INDEX "leads_conversation_id_idx" ON "leads"("conversation_id");

-- CreateIndex
CREATE UNIQUE INDEX "leads_organization_id_leadgen_id_key" ON "leads"("organization_id", "leadgen_id");

-- AddForeignKey
ALTER TABLE "lead_pages" ADD CONSTRAINT "lead_pages_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_forms" ADD CONSTRAINT "lead_forms_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_forms" ADD CONSTRAINT "lead_forms_lead_page_id_fkey" FOREIGN KEY ("lead_page_id") REFERENCES "lead_pages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_lead_page_id_fkey" FOREIGN KEY ("lead_page_id") REFERENCES "lead_pages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

