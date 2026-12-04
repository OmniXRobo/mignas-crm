import type { PrismaClient } from '@flydesk/db';
import { claimApprovalAlerts } from '@flydesk/social';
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
