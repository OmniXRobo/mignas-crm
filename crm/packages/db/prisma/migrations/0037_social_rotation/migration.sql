-- Library auto-schedule (ADR 0056): a schedule can post several library posts in turn.
ALTER TABLE "social_schedules" ADD COLUMN "rotation_content_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];
