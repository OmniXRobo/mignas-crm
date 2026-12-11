-- Attendance office range, working hours, leave and notices (ADR 0049).

-- AlterTable
ALTER TABLE "attendance_settings"
    ADD COLUMN "geofence_enabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "office_name" TEXT,
    ADD COLUMN "office_loc_enc" BYTEA,
    ADD COLUMN "geofence_radius_m" INTEGER NOT NULL DEFAULT 100,
    ADD COLUMN "work_start" TEXT NOT NULL DEFAULT '09:00',
    ADD COLUMN "work_end" TEXT NOT NULL DEFAULT '18:00',
    ADD COLUMN "grace_minutes" INTEGER NOT NULL DEFAULT 15,
    ADD COLUMN "work_days" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5]::INTEGER[],
    ADD COLUMN "count_from" DATE,
    ADD COLUMN "notify_staff" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "attendance_shifts" ADD COLUMN "late_minutes" INTEGER;

-- CreateTable
CREATE TABLE "leave_days" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "department_id" UUID,
    "day" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leave_days_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_notices" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "end_day" DATE,
    "minutes" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(3),
    "pushed_at" TIMESTAMPTZ(3),

    CONSTRAINT "attendance_notices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "leave_days_user_id_day_key" ON "leave_days"("user_id", "day");

-- CreateIndex
CREATE INDEX "leave_days_organization_id_day_idx" ON "leave_days"("organization_id", "day");

-- CreateIndex
CREATE INDEX "attendance_notices_user_id_created_at_idx" ON "attendance_notices"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "attendance_notices_pushed_at_created_at_idx" ON "attendance_notices"("pushed_at", "created_at");

-- A person is told once per day that they were late or absent (raw: Prisma has no partial unique).
CREATE UNIQUE INDEX "attendance_notices_once_per_day" ON "attendance_notices"("user_id", "day", "kind")
    WHERE "kind" IN ('late', 'absent');

-- AddForeignKey
ALTER TABLE "leave_days" ADD CONSTRAINT "leave_days_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_notices" ADD CONSTRAINT "attendance_notices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
