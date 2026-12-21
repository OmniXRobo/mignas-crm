-- LinkedIn personal profiles (ADR 0069): a second developer app per business, kept apart from the
-- company-page app.
ALTER TABLE "social_oauth_apps" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'default';

ALTER TABLE "social_oauth_apps" DROP CONSTRAINT "social_oauth_apps_pkey",
ADD CONSTRAINT "social_oauth_apps_pkey" PRIMARY KEY ("organization_id", "platform", "kind");
