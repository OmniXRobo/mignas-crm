-- AlterTable
ALTER TABLE "hr_application_events" ALTER COLUMN "actor_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "hr_candidate_files" ALTER COLUMN "uploaded_by" DROP NOT NULL;

-- AlterTable
ALTER TABLE "hr_candidates" ALTER COLUMN "created_by" DROP NOT NULL;

-- AlterTable
ALTER TABLE "hr_jobs" ADD COLUMN     "careers_visible" BOOLEAN NOT NULL DEFAULT false;

