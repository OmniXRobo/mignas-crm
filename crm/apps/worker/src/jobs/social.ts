import type { PrismaClient } from '@flydesk/db';
import { claimLeadNotifications } from '@flydesk/inbox';
import { REPORT_PLATFORM_LABEL } from '@flydesk/shared';
import {
  claimApprovalAlerts,
  claimExpiryAlerts,
  claimFailureAlerts,
  claimHoldAlerts,
  claimManualReminders,
  claimBufferAlerts,
} from '@flydesk/social';
import type { PushSender } from '../fcm.js';

/**
 * Tells the people who approve social posts (Admins, Social Media Managers, Owners) on their
 * phones that a draft is ready (ADR 0047). Each post is claimed once; in the web app the waiting
 * posts show on the Social posts page and its menu badge whether or not phones are set up.
 */
export async function sweepSocialApprovals(
  prisma: PrismaClient,
  sender: PushSender | null,
  now = new Date(),
): Promise<{ posts: number; sent: number; invalid: number; failed: number }> {
  const result = { posts: 0, sent: 0, invalid: 0, failed: 0 };
  if (!sender) return result;
  const alerts = await claimApprovalAlerts({ prisma }, now);
  for (const a of alerts) {
    result.posts++;
    if (!a.userIds.length) continue;
    const devices = await prisma.pushDevice.findMany({
      where: {
        userId: { in: a.userIds },
        revokedAt: null,
        session: { revokedAt: null, stage: 'active', expiresAt: { gt: now } },
        user: { status: 'active', deletedAt: null },
      },
    });
    for (const d of devices) {
      try {
        const r = await sender.send({
          token: d.token,
          platform: d.platform === 'ios' ? 'ios' : 'android',
          title: 'Social post ready for approval',
          body: a.brief.slice(0, 180),
          tag: `social-post-${a.postId}`,
          data: { url: `/social/posts?open=${a.postId}` },
        });
        if (r === 'sent') result.sent++;
        else if (r === 'invalid_token') {
          result.invalid++;
          await prisma.pushDevice.update({ where: { id: d.id }, data: { revokedAt: now } });
        }
      } catch {
        result.failed++;
      }
    }
  }
  return result;
}

type Alert = { id: string; title: string; body: string; url: string; userIds: string[] };

async function pushAll(
  prisma: PrismaClient,
  sender: PushSender,
  alerts: Alert[],
  now: Date,
): Promise<{ sent: number; invalid: number; failed: number }> {
  const result = { sent: 0, invalid: 0, failed: 0 };
  for (const a of alerts) {
    if (!a.userIds.length) continue;
    const devices = await prisma.pushDevice.findMany({
      where: {
        userId: { in: a.userIds },
        revokedAt: null,
        session: { revokedAt: null, stage: 'active', expiresAt: { gt: now } },
        user: { status: 'active', deletedAt: null },
      },
    });
    for (const d of devices) {
      try {
        const r = await sender.send({
          token: d.token,
          platform: d.platform === 'ios' ? 'ios' : 'android',
          title: a.title,
          body: a.body.slice(0, 180),
          tag: a.id,
          data: { url: a.url },
        });
        if (r === 'sent') result.sent++;
        else if (r === 'invalid_token') {
          result.invalid++;
          await prisma.pushDevice.update({ where: { id: d.id }, data: { revokedAt: now } });
        }
      } catch {
        result.failed++;
      }
    }
  }
  return result;
}

/**
 * Library publishing (ADR 0051): tells publishers when a post failed, and reminds them of manual
 * publications that are due. Both are claimed once; without phones set up they show on the
 * Social media pages only.
 */
export async function sweepPublishingAlerts(
  prisma: PrismaClient,
  sender: PushSender | null,
  now = new Date(),
): Promise<{ failures: number; reminders: number; holds: number; expiring: number; sent: number }> {
  if (!sender) return { failures: 0, reminders: 0, holds: 0, expiring: 0, sent: 0 };
  const failures = await claimFailureAlerts({ prisma }, now);
  const reminders = await claimManualReminders({ prisma }, now);
  const holds = await claimHoldAlerts({ prisma }, now);
  const buffer = await claimBufferAlerts({ prisma }, now);
  const expiring = await claimExpiryAlerts({ prisma }, now);
  const r = await pushAll(
    prisma,
    sender,
    [
      ...failures.map((f) => ({
        id: `social-failed-${f.postId}`,
        title: 'Social post failed to publish',
        body: f.title,
        url: `/social/manage?tab=history`,
        userIds: f.userIds,
      })),
      ...reminders.map((t) => ({
        id: `social-manual-${t.taskId}`,
        title: `Time to post on ${t.destination}`,
        body: t.title,
        url: `/social/manage?tab=manual`,
        userIds: t.userIds,
      })),
      // Account protection (ADR 0054): publishing paused, with the reason.
      ...holds.map((h) => ({
        id: `social-hold-${h.holdId}`,
        title: 'Social publishing paused',
        body: h.message,
        url: `/social/manage?tab=grouplib`,
        userIds: h.userIds,
      })),
      // A sign-in about to end (ADR 0074), told before posts start to fail.
      ...expiring.map((a) => ({
        id: `social-sign-in-${a.accountId}-${a.end.toISOString().slice(0, 10)}`,
        title: `${REPORT_PLATFORM_LABEL[a.platform]} sign-in ends soon`,
        body: `${a.name}: connect it again before ${a.end.toISOString().slice(0, 10)}, or posts there stop.`,
        url: '/social/manage?tab=accounts',
        userIds: a.userIds,
      })),
      // X through Buffer (ADR 0070): key expiry and API usage warnings for administrators.
      ...buffer.map((b) => ({ ...b, url: '/social/buffer' })),
    ],
    now,
  );
  return {
    failures: failures.length,
    reminders: reminders.length,
    holds: holds.length,
    expiring: expiring.length,
    sent: r.sent,
  };
}

const LEAD_TITLES: Record<string, string> = {
  new: 'New lead assigned to you',
  escalated: 'Lead handed to you (no reply in time)',
  unanswered: 'A lead has not been answered',
  unassigned: 'A new lead is waiting for someone',
};

/** Lead automation notifications (ADR 0052): new leads, escalations and unanswered leads. */
export async function sweepLeadNotifications(
  prisma: PrismaClient,
  sender: PushSender | null,
  now = new Date(),
): Promise<{ leads: number; sent: number }> {
  if (!sender) return { leads: 0, sent: 0 };
  const rows = await claimLeadNotifications(prisma, now);
  const r = await pushAll(
    prisma,
    sender,
    rows.map((n) => ({
      id: `lead-${n.intakeId}-${n.kind}`,
      title: LEAD_TITLES[n.kind] ?? 'Lead update',
      body: 'Open the CRM to see the lead and reply.',
      url: n.conversationId ? `/inbox?c=${n.conversationId}` : '/lead-automation?tab=unassigned',
      userIds: n.userIds,
    })),
    now,
  );
  return { leads: rows.length, sent: r.sent };
}
