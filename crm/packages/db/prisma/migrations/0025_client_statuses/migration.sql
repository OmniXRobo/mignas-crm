-- The business's own list of client statuses, and each client's current one (ADR 0037).
CREATE TABLE "client_statuses" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "closed" BOOLEAN NOT NULL DEFAULT false,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "client_statuses_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "client_statuses_organization_id_position_idx" ON "client_statuses"("organization_id", "position");

ALTER TABLE "client_statuses" ADD CONSTRAINT "client_statuses_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "contacts"
  ADD COLUMN "status_id" UUID,
  ADD COLUMN "status_changed_at" TIMESTAMPTZ(3);

CREATE INDEX "contacts_status_id_idx" ON "contacts"("status_id");

ALTER TABLE "contacts" ADD CONSTRAINT "contacts_status_id_fkey" FOREIGN KEY ("status_id") REFERENCES "client_statuses"("id") ON DELETE SET NULL ON UPDATE CASCADE;
