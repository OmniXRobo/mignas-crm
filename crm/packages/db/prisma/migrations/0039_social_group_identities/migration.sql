-- Group posting accounts (ADR 0058): the Facebook Page, Facebook profile or LinkedIn profile that
-- joined each group. No credentials are stored.
ALTER TABLE "social_destinations" ADD COLUMN "identity_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];

ALTER TABLE "social_manual_tasks" ADD COLUMN "identity_id" UUID;

CREATE TABLE "social_group_identities" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "account_id" UUID,
    "profile_url" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_sync_at" TIMESTAMPTZ(3),
    "last_sync_count" INTEGER,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "social_group_identities_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "social_group_identities_organization_id_idx" ON "social_group_identities"("organization_id");
