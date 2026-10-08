-- Staff IDs: staff can sign in with an ID instead of an email (ADR 0025).
-- AlterTable
ALTER TABLE "users" ADD COLUMN     "login_id" TEXT,
ALTER COLUMN "email" DROP NOT NULL;

-- Every account keeps a way to sign in.
ALTER TABLE "users" ADD CONSTRAINT "users_email_or_login_id" CHECK ("email" IS NOT NULL OR "login_id" IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "users_organization_id_login_id_key" ON "users"("organization_id", "login_id");
