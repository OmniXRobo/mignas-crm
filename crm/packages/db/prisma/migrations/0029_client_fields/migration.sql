-- The business's own client details (ADR 0044): the fields, and each client's values by field id.
CREATE TABLE "client_fields" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'text',
    "options" JSONB NOT NULL DEFAULT '[]',
    "on_card" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "client_fields_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "client_fields_organization_id_position_idx" ON "client_fields"("organization_id", "position");

ALTER TABLE "client_fields" ADD CONSTRAINT "client_fields_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "contacts" ADD COLUMN "fields" JSONB NOT NULL DEFAULT '{}';
