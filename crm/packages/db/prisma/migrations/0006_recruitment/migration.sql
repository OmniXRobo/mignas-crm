-- Recruitment (HR domain, ADR 0017): jobs, candidates, applications, interviews, scorecards.

-- CreateEnum
CREATE TYPE "HrJobStatus" AS ENUM ('draft', 'open', 'on_hold', 'closed');

-- CreateEnum
CREATE TYPE "HrEmploymentType" AS ENUM ('full_time', 'part_time', 'contract', 'internship');

-- CreateEnum
CREATE TYPE "HrCandidateSource" AS ENUM ('walk_in', 'referral', 'website', 'whatsapp', 'job_board', 'social_media', 'agency', 'other');

-- CreateEnum
CREATE TYPE "HrApplicationOutcome" AS ENUM ('active', 'hired', 'rejected', 'withdrawn', 'talent_pool');

-- CreateEnum
CREATE TYPE "HrInterviewMode" AS ENUM ('in_person', 'video', 'phone');

-- CreateEnum
CREATE TYPE "HrInterviewStatus" AS ENUM ('scheduled', 'completed', 'no_show', 'cancelled');

-- CreateEnum
CREATE TYPE "HrRecommendation" AS ENUM ('strong_yes', 'yes', 'no', 'strong_no');

-- CreateTable
CREATE TABLE "hr_jobs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "department_id" UUID,
    "title" TEXT NOT NULL,
    "location" TEXT,
    "employment_type" "HrEmploymentType" NOT NULL DEFAULT 'full_time',
    "status" "HrJobStatus" NOT NULL DEFAULT 'open',
    "openings" INTEGER NOT NULL DEFAULT 1,
    "description" TEXT,
    "stages" TEXT[],
    "owner_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "hr_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_candidates" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "email" TEXT,
    "phone_e164" TEXT,
    "nationality" TEXT,
    "current_location" TEXT,
    "uae_visa_status" TEXT,
    "notice_period" TEXT,
    "expected_salary_enc" BYTEA,
    "source" "HrCandidateSource" NOT NULL DEFAULT 'other',
    "tags" TEXT[],
    "summary" TEXT,
    "owner_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "hr_candidates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_applications" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "outcome" "HrApplicationOutcome" NOT NULL DEFAULT 'active',
    "outcome_reason" TEXT,
    "owner_id" UUID,
    "applied_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stage_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "hr_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_application_events" (
    "id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "from_stage" TEXT,
    "to_stage" TEXT,
    "outcome" TEXT,
    "note" TEXT,
    "actor_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_application_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_interviews" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "round" TEXT NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "duration_min" INTEGER NOT NULL DEFAULT 30,
    "mode" "HrInterviewMode" NOT NULL DEFAULT 'in_person',
    "location" TEXT,
    "video_url" TEXT,
    "status" "HrInterviewStatus" NOT NULL DEFAULT 'scheduled',
    "notes" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "hr_interviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_interview_panel" (
    "interview_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,

    CONSTRAINT "hr_interview_panel_pkey" PRIMARY KEY ("interview_id","user_id")
);

-- CreateTable
CREATE TABLE "hr_scorecards" (
    "id" UUID NOT NULL,
    "interview_id" UUID NOT NULL,
    "interviewer_id" UUID NOT NULL,
    "recommendation" "HrRecommendation" NOT NULL,
    "ratings" JSONB NOT NULL,
    "comments" TEXT,
    "submitted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_scorecards_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hr_jobs_organization_id_status_idx" ON "hr_jobs"("organization_id", "status");

-- CreateIndex
CREATE INDEX "hr_candidates_organization_id_full_name_idx" ON "hr_candidates"("organization_id", "full_name");

-- CreateIndex
CREATE INDEX "hr_candidates_organization_id_phone_e164_idx" ON "hr_candidates"("organization_id", "phone_e164");

-- CreateIndex
CREATE INDEX "hr_candidates_organization_id_email_idx" ON "hr_candidates"("organization_id", "email");

-- CreateIndex
CREATE INDEX "hr_applications_job_id_outcome_stage_idx" ON "hr_applications"("job_id", "outcome", "stage");

-- CreateIndex
CREATE UNIQUE INDEX "hr_applications_candidate_id_job_id_key" ON "hr_applications"("candidate_id", "job_id");

-- CreateIndex
CREATE INDEX "hr_application_events_application_id_at_idx" ON "hr_application_events"("application_id", "at");

-- CreateIndex
CREATE INDEX "hr_interviews_organization_id_starts_at_idx" ON "hr_interviews"("organization_id", "starts_at");

-- CreateIndex
CREATE INDEX "hr_interviews_application_id_idx" ON "hr_interviews"("application_id");

-- CreateIndex
CREATE INDEX "hr_interview_panel_user_id_idx" ON "hr_interview_panel"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "hr_scorecards_interview_id_interviewer_id_key" ON "hr_scorecards"("interview_id", "interviewer_id");

-- AddForeignKey
ALTER TABLE "hr_applications" ADD CONSTRAINT "hr_applications_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "hr_candidates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_applications" ADD CONSTRAINT "hr_applications_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "hr_jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_application_events" ADD CONSTRAINT "hr_application_events_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "hr_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_interviews" ADD CONSTRAINT "hr_interviews_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "hr_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_interview_panel" ADD CONSTRAINT "hr_interview_panel_interview_id_fkey" FOREIGN KEY ("interview_id") REFERENCES "hr_interviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hr_scorecards" ADD CONSTRAINT "hr_scorecards_interview_id_fkey" FOREIGN KEY ("interview_id") REFERENCES "hr_interviews"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

