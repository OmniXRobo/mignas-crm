-- Facebook and LinkedIn group automation (ADR 0054): the group library's fields on
-- social_destinations, targeting on library content, group options on schedules, relevance and
-- reference codes on manual tasks, the AI relevance cache, publishing holds (account protection)
-- and leads attributed to group posts. Additive only: no existing row is changed except the new
-- url_key, filled in below for groups that were already saved.

-- AlterTable
ALTER TABLE "social_contents" ADD COLUMN     "audience" TEXT,
ADD COLUMN     "keywords" TEXT,
ADD COLUMN     "languages" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "objective" TEXT,
ADD COLUMN     "products" TEXT,
ADD COLUMN     "target_countries" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "social_destinations" ADD COLUMN     "activity" TEXT NOT NULL DEFAULT 'unknown',
ADD COLUMN     "audience" TEXT,
ADD COLUMN     "blacklist_reason" TEXT,
ADD COLUMN     "blacklisted" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "categorized_at" TIMESTAMPTZ(3),
ADD COLUMN     "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "languages" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "member_count" INTEGER,
ADD COLUMN     "membership" TEXT NOT NULL DEFAULT 'unknown',
ADD COLUMN     "min_days_between_posts" INTEGER,
ADD COLUMN     "permission" TEXT NOT NULL DEFAULT 'unknown',
ADD COLUMN     "promotion" TEXT NOT NULL DEFAULT 'unknown',
ADD COLUMN     "rules_note" TEXT,
ADD COLUMN     "url_key" TEXT;

-- AlterTable
ALTER TABLE "social_manual_tasks" ADD COLUMN     "problem" TEXT,
ADD COLUMN     "ref_code" TEXT,
ADD COLUMN     "score" INTEGER;

-- AlterTable
ALTER TABLE "social_schedules" ADD COLUMN     "group_options" JSONB;

-- CreateTable
CREATE TABLE "social_group_scores" (
    "organization_id" UUID NOT NULL,
    "content_id" UUID NOT NULL,
    "destination_id" UUID NOT NULL,
    "content_version" INTEGER NOT NULL,
    "group_updated_at" TIMESTAMPTZ(3) NOT NULL,
    "category" INTEGER NOT NULL,
    "audience" INTEGER NOT NULL,
    "conflict" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "provider" TEXT NOT NULL,
    "scored_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_group_scores_pkey" PRIMARY KEY ("content_id","destination_id")
);

-- CreateTable
CREATE TABLE "social_publishing_holds" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "account_id" UUID,
    "platform" TEXT,
    "destination_id" UUID,
    "kind" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notified_at" TIMESTAMPTZ(3),
    "resolved_at" TIMESTAMPTZ(3),
    "resolved_by" UUID,
    "resolve_note" TEXT,

    CONSTRAINT "social_publishing_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_group_leads" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "lead_intake_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "destination_id" UUID,
    "schedule_id" UUID,
    "content_id" UUID,
    "ref_code" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "social_group_leads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "social_group_scores_organization_id_idx" ON "social_group_scores"("organization_id");

-- CreateIndex
CREATE INDEX "social_publishing_holds_organization_id_resolved_at_idx" ON "social_publishing_holds"("organization_id", "resolved_at");

-- CreateIndex
CREATE INDEX "social_publishing_holds_account_id_resolved_at_idx" ON "social_publishing_holds"("account_id", "resolved_at");

-- CreateIndex
CREATE UNIQUE INDEX "social_group_leads_lead_intake_id_key" ON "social_group_leads"("lead_intake_id");

-- CreateIndex
CREATE INDEX "social_group_leads_organization_id_created_at_idx" ON "social_group_leads"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "social_group_leads_destination_id_idx" ON "social_group_leads"("destination_id");

-- CreateIndex
CREATE UNIQUE INDEX "social_manual_tasks_ref_code_key" ON "social_manual_tasks"("ref_code");

-- CreateIndex
CREATE INDEX "social_manual_tasks_destination_id_due_at_idx" ON "social_manual_tasks"("destination_id", "due_at");

-- AddForeignKey
ALTER TABLE "social_publishing_holds" ADD CONSTRAINT "social_publishing_holds_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "social_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- One entry per group per business: the address reduced to the platform's group id. Groups
-- saved before this migration get their key; if the same group was saved twice, only the oldest
-- one gets it (the others stay as they are and can be merged by hand).
WITH keyed AS (
    SELECT id, organization_id,
        CASE
            WHEN kind = 'facebook_group'
                THEN 'fb:' || lower(substring(url FROM '(?i)facebook\.com/groups/([^/?#]+)'))
            WHEN kind = 'linkedin_group'
                THEN 'li:' || lower(substring(url FROM '(?i)linkedin\.com/groups/([^/?#]+)'))
        END AS k,
        created_at
    FROM "social_destinations"
    WHERE deleted_at IS NULL AND kind IN ('facebook_group', 'linkedin_group')
), firsts AS (
    SELECT id, k, row_number() OVER (PARTITION BY organization_id, k ORDER BY created_at, id) AS n
    FROM keyed WHERE k IS NOT NULL
)
UPDATE "social_destinations" d SET url_key = f.k FROM firsts f WHERE d.id = f.id AND f.n = 1;

CREATE UNIQUE INDEX "social_destinations_org_url_key_live" ON "social_destinations"("organization_id", "url_key")
    WHERE "deleted_at" IS NULL AND "url_key" IS NOT NULL;
