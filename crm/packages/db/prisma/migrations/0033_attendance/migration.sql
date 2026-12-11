-- Attendance (ADR 0048): sign in and out of work with the device's location, and live tracking of
-- staff who agree while they are signed in. Every location is field-encrypted (AES-256-GCM).

-- CreateTable
CREATE TABLE "attendance_settings" (
    "organization_id" UUID NOT NULL,
    "require_location" BOOLEAN NOT NULL DEFAULT true,
    "tracking_enabled" BOOLEAN NOT NULL DEFAULT false,
    "tracking_interval_sec" INTEGER NOT NULL DEFAULT 300,
    "auto_sign_out_hours" INTEGER NOT NULL DEFAULT 14,
    "retention_days" INTEGER NOT NULL DEFAULT 90,
    "map_tile_url" TEXT,
    "map_attribution" TEXT,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "attendance_settings_pkey" PRIMARY KEY ("organization_id")
);

-- CreateTable
CREATE TABLE "attendance_shifts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "department_id" UUID,
    "sign_in_at" TIMESTAMPTZ(3) NOT NULL,
    "sign_in_loc_enc" BYTEA,
    "sign_in_accuracy_m" INTEGER,
    "sign_in_source" TEXT NOT NULL DEFAULT 'web',
    "sign_in_note" TEXT,
    "sign_out_at" TIMESTAMPTZ(3),
    "sign_out_loc_enc" BYTEA,
    "sign_out_accuracy_m" INTEGER,
    "sign_out_source" TEXT,
    "sign_out_note" TEXT,
    "end_kind" TEXT,
    "closed_by" UUID,
    "open_key" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "attendance_shifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "location_points" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "shift_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "loc_enc" BYTEA NOT NULL,
    "accuracy_m" INTEGER,
    "source" TEXT NOT NULL DEFAULT 'web',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "location_points_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tracking_consents" (
    "user_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "given_at" TIMESTAMPTZ(3),
    "withdrawn_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tracking_consents_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE INDEX "attendance_shifts_organization_id_sign_in_at_idx" ON "attendance_shifts"("organization_id", "sign_in_at");

-- CreateIndex
CREATE INDEX "attendance_shifts_user_id_sign_in_at_idx" ON "attendance_shifts"("user_id", "sign_in_at");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_shifts_open_key_key" ON "attendance_shifts"("open_key");

-- CreateIndex
CREATE INDEX "location_points_organization_id_at_idx" ON "location_points"("organization_id", "at");

-- CreateIndex
CREATE UNIQUE INDEX "location_points_shift_id_at_key" ON "location_points"("shift_id", "at");

-- AddForeignKey
ALTER TABLE "attendance_settings" ADD CONSTRAINT "attendance_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_shifts" ADD CONSTRAINT "attendance_shifts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_shifts" ADD CONSTRAINT "attendance_shifts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "location_points" ADD CONSTRAINT "location_points_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "attendance_shifts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracking_consents" ADD CONSTRAINT "tracking_consents_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Permissions (only the seeded system roles change; roles the Founder built keep what they have).
-- Everyone records and reads their own attendance; Team Leaders read their department's; Admins,
-- Owners and the Founder read everyone's and manage the settings.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'own'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('attendance.record'), ('attendance.read')) AS k(key)
WHERE r.system AND r.key IN ('team_leader', 'staff', 'social_manager')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, 'attendance.read', 'department'::"Scope", false
FROM roles r
WHERE r.system AND r.key = 'team_leader'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, k.key, 'all'::"Scope", false
FROM roles r
CROSS JOIN (VALUES ('attendance.record'), ('attendance.read'), ('attendance.manage')) AS k(key)
WHERE r.system AND r.key IN ('founder', 'owner', 'admin')
ON CONFLICT DO NOTHING;
