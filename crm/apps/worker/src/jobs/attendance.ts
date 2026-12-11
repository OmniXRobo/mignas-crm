import { randomUUID } from 'node:crypto';
import { appendAudit, type PrismaClient } from '@flydesk/db';
import { clockMinutes, localParts, zonedMidnight } from '@flydesk/shared';
import type { PushSender } from '../fcm.js';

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

const FOUNDER_LEVEL = 0;

/**
 * Absent days (ADR 0049), every ten minutes: once a working day is over in the business's time
 * zone, each person who records attendance and neither signed in that day nor was on leave gets
 * an "absent" notice (once a day; the push sweep sends it to their phone). Only for businesses
 * that tell staff, from the day counting starts. Nothing is stored for the report itself: the
 * monthly report works absences out from shifts and leave.
 */
export async function markAbsences(
  prisma: PrismaClient,
  now = new Date(),
): Promise<{ marked: number }> {
  const settings = await prisma.attendanceSettings.findMany({
    where: { notifyStaff: true },
    include: { organization: { select: { timezone: true } } },
  });
  let marked = 0;
  for (const s of settings) {
    let tz = 'UTC';
    try {
      new Intl.DateTimeFormat('en', { timeZone: s.organization.timezone });
      tz = s.organization.timezone;
    } catch {
      /* an unknown zone counts in UTC, as the API does */
    }
    const local = localParts(now, tz);
    if (!s.workDays.includes(local.weekday)) continue;
    if (local.minutes < clockMinutes(s.workEnd)) continue;
    let countFrom = s.countFrom?.toISOString().slice(0, 10) ?? null;
    if (!countFrom) {
      const first = await prisma.attendanceShift.findFirst({
        where: { organizationId: s.organizationId },
        orderBy: { signInAt: 'asc' },
        select: { signInAt: true },
      });
      countFrom = first ? localParts(first.signInAt, tz).day : null;
    }
    if (!countFrom || local.day < countFrom) continue;
    const from = zonedMidnight(local.day, tz);
    const to = new Date(from.getTime() + 86_400_000);
    const day = new Date(`${local.day}T00:00:00Z`);
    const absent = await prisma.user.findMany({
      where: {
        organizationId: s.organizationId,
        status: 'active',
        deletedAt: null,
        // Joined before the day started.
        createdAt: { lt: from },
        roles: {
          some: { role: { permissions: { some: { permissionKey: 'attendance.record' } } } },
          none: { role: { level: FOUNDER_LEVEL } },
        },
        shifts: { none: { signInAt: { gte: from, lt: to } } },
        leaveDays: { none: { day } },
        attendanceNotices: { none: { kind: 'absent', day } },
      },
      select: { id: true },
      take: 2000,
    });
    for (const u of absent) {
      await prisma.$transaction(async (tx) => {
        const n = await tx.$executeRaw`
          INSERT INTO attendance_notices (id, organization_id, user_id, kind, day)
          VALUES (${randomUUID()}::uuid, ${s.organizationId}::uuid, ${u.id}::uuid, 'absent', ${local.day}::date)
          ON CONFLICT DO NOTHING`;
        if (!n) return;
        marked++;
        await appendAudit(tx, {
          organizationId: s.organizationId,
          actorType: 'system',
          action: 'attendance.absent_notice',
          entityType: 'user',
          entityId: u.id,
          metadata: { day: local.day },
        });
      });
    }
  }
  return { marked };
}

const SHORT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const short = (d: Date) => SHORT.format(d);

/** The phone notification for a notice. Exported for tests. */
export function noticeText(n: {
  kind: string;
  day: Date;
  endDay: Date | null;
  minutes: number | null;
}): { title: string; body: string } {
  switch (n.kind) {
    case 'late':
      return {
        title: 'You were late today',
        body: `You signed in ${String(n.minutes ?? 0)} min after the start time on ${short(n.day)}.`,
      };
    case 'absent':
      return {
        title: 'Marked absent',
        body: `No sign-in on ${short(n.day)}. Tell your manager if you were working or on leave.`,
      };
    default: {
      const until =
        n.endDay && n.endDay.getTime() !== n.day.getTime() ? ` – ${short(n.endDay)}` : '';
      return { title: 'Leave recorded', body: `You are on leave ${short(n.day)}${until}.` };
    }
  }
}

/** Notices not yet sent; older ones are left for the page only. */
const NOTICE_PUSH_WINDOW_MS = 24 * 60 * 60_000;

/**
 * Sends each new attendance notice (late, absent, leave) to the person's phones, once: the
 * notice is claimed first, so several workers never send it twice (ADR 0049).
 */
export async function sweepAttendanceNotices(
  prisma: PrismaClient,
  sender: PushSender,
  now = new Date(),
): Promise<{ notices: number; sent: number; invalid: number; failed: number }> {
  const result = { notices: 0, sent: 0, invalid: 0, failed: 0 };
  const due = await prisma.attendanceNotice.findMany({
    where: { pushedAt: null, createdAt: { gt: new Date(now.getTime() - NOTICE_PUSH_WINDOW_MS) } },
    orderBy: { createdAt: 'asc' },
    take: 200,
  });
  for (const n of due) {
    const claimed = await prisma.attendanceNotice.updateMany({
      where: { id: n.id, pushedAt: null },
      data: { pushedAt: now },
    });
    if (!claimed.count) continue;
    result.notices++;
    const devices = await prisma.pushDevice.findMany({
      where: {
        userId: n.userId,
        revokedAt: null,
        session: { revokedAt: null, stage: 'active', expiresAt: { gt: now } },
        user: { status: 'active', deletedAt: null },
      },
    });
    const text = noticeText(n);
    for (const d of devices) {
      try {
        const r = await sender.send({
          token: d.token,
          platform: d.platform === 'ios' ? 'ios' : 'android',
          title: text.title,
          body: text.body,
          tag: `attendance-${n.kind}-${n.day.toISOString().slice(0, 10)}`,
          data: { url: '/attendance' },
        });
        if (r === 'sent') result.sent++;
        else if (r === 'invalid_token') {
          result.invalid++;
          await prisma.pushDevice.update({ where: { id: d.id }, data: { revokedAt: now } });
        } else result.failed++;
      } catch {
        result.failed++;
      }
    }
  }
  return result;
}
