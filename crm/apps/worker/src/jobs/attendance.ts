import { appendAudit, type PrismaClient } from '@flydesk/db';

/** Defaults when a business has never saved its attendance settings (ADR 0048). */
const DEFAULT_AUTO_SIGN_OUT_HOURS = 14;
const DEFAULT_RETENTION_DAYS = 90;

/**
 * Attendance housekeeping (ADR 0048), hourly:
 * - closes shifts still open after the business's limit (someone forgot to sign out); the shift
 *   ends at the limit, without a location, and the audit log records it;
 * - deletes live-tracking points older than the business's retention (sign-in and sign-out points
 *   stay with the shift).
 */
export async function attendanceHousekeeping(
  prisma: PrismaClient,
  now = new Date(),
): Promise<{ closed: number; pruned: number }> {
  const stale = await prisma.$queryRaw<
    { id: string; organization_id: string; user_id: string; ends_at: Date }[]
  >`
    SELECT s.id, s.organization_id, s.user_id,
           s.sign_in_at + make_interval(hours => COALESCE(a.auto_sign_out_hours, ${DEFAULT_AUTO_SIGN_OUT_HOURS}::int)) AS ends_at
    FROM attendance_shifts s
    LEFT JOIN attendance_settings a ON a.organization_id = s.organization_id
    WHERE s.sign_out_at IS NULL
      AND s.sign_in_at + make_interval(hours => COALESCE(a.auto_sign_out_hours, ${DEFAULT_AUTO_SIGN_OUT_HOURS}::int)) <= ${now}
    LIMIT 500`;
  let closed = 0;
  for (const s of stale) {
    await prisma.$transaction(async (tx) => {
      const r = await tx.attendanceShift.updateMany({
        where: { id: s.id, signOutAt: null },
        data: { signOutAt: s.ends_at, endKind: 'auto', openKey: null, version: { increment: 1 } },
      });
      if (!r.count) return;
      closed++;
      await appendAudit(tx, {
        organizationId: s.organization_id,
        actorType: 'system',
        action: 'attendance.auto_sign_out',
        entityType: 'attendance_shift',
        entityId: s.id,
        metadata: { userId: s.user_id },
      });
    });
  }
  const pruned = await prisma.$executeRaw`
    DELETE FROM location_points p
    USING (
      SELECT o.id AS organization_id, COALESCE(a.retention_days, ${DEFAULT_RETENTION_DAYS}::int) AS days
      FROM organizations o LEFT JOIN attendance_settings a ON a.organization_id = o.id
    ) r
    WHERE p.organization_id = r.organization_id
      AND p.at < ${now}::timestamptz - make_interval(days => r.days)`;
  return { closed, pruned };
}
