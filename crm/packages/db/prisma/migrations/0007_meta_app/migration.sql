-- CreateTable
CREATE TABLE "meta_apps" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "app_id" TEXT NOT NULL,
    "app_secret_enc" BYTEA NOT NULL,
    "verify_token_enc" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_by" UUID,

    CONSTRAINT "meta_apps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "meta_apps_organization_id_key" ON "meta_apps"("organization_id");

-- AddForeignKey
ALTER TABLE "meta_apps" ADD CONSTRAINT "meta_apps_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

