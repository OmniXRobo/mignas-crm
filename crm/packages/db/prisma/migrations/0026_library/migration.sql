-- The team's shared Files page: folders and virus-scanned files (ADR 0039).
CREATE TABLE "library_folders" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "parent_id" UUID,
    "name" TEXT NOT NULL,
    "managers_only" BOOLEAN NOT NULL DEFAULT false,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "library_folders_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "library_files" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "folder_id" UUID,
    "name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "library_files_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "library_folders_organization_id_parent_id_idx" ON "library_folders"("organization_id", "parent_id");
CREATE INDEX "library_files_organization_id_folder_id_idx" ON "library_files"("organization_id", "folder_id");

ALTER TABLE "library_folders" ADD CONSTRAINT "library_folders_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "library_folders" ADD CONSTRAINT "library_folders_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "library_folders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "library_files" ADD CONSTRAINT "library_files_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "library_files" ADD CONSTRAINT "library_files_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "library_folders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
