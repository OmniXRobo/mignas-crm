-- CreateTable
CREATE TABLE "hr_candidate_files" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "uploaded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "hr_candidate_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hr_candidate_files_candidate_id_created_at_idx" ON "hr_candidate_files"("candidate_id", "created_at");

-- AddForeignKey
ALTER TABLE "hr_candidate_files" ADD CONSTRAINT "hr_candidate_files_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "hr_candidates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "hr_interviews" ADD COLUMN     "reminder_sent_at" TIMESTAMPTZ(3);
