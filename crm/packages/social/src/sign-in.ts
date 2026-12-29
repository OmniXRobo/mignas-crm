import type { PrismaClient } from '@flydesk/db';
import type { SocialPlatform } from '@flydesk/shared';
import { isAuthError } from './instagram-check.js';

/**
 * When an account must be connected again (ADR 0074). Access tokens that the CRM renews by itself
 * (X every two hours, YouTube every hour) are not a warning; the end of the sign-in is. Google and
 * X do not always say when that is: then it is `unknown` and never guessed.
 */
export type SignInState = 'ok' | 'unknown' | 'expiring' | 'expired';

const DAY = 86_400_000;
const RENEWED: readonly string[] = ['x', 'youtube'];

/** A Google app still in "Testing" ends every sign-in after 7 days: warn 2 days before. */
export const warnDaysBefore = (platform: SocialPlatform): number =>
  platform === 'youtube' ? 2 : 7;

export interface SignInRow {
  platform: SocialPlatform;
  enabled: boolean;
  credentialsEnc: Uint8Array | null;
  tokenExpiresAt: Date | null;
  signInExpiresAt: Date | null;
  lastError: string | null;
}

export function signInStatus(
  a: SignInRow,
  now = new Date(),
): { state: SignInState; end: Date | null } {
  const end = a.signInExpiresAt ?? (RENEWED.includes(a.platform) ? null : a.tokenExpiresAt);
  if (!a.credentialsEnc) return { state: 'ok', end: null };
  if (isAuthError(a.lastError) || (end && end <= now)) return { state: 'expired', end };
  if (end && end.getTime() - now.getTime() <= warnDaysBefore(a.platform) * DAY)
    return { state: 'expiring', end };
  return { state: !end && RENEWED.includes(a.platform) ? 'unknown' : 'ok', end };
}

/** Sign-ins about to end that managers were not told of yet, each claimed once. */
export async function claimExpiryAlerts(
  deps: { prisma: PrismaClient },
  now = new Date(),
): Promise<
  { accountId: string; name: string; platform: SocialPlatform; end: Date; userIds: string[] }[]
> {
  const rows = await deps.prisma.socialAccount.findMany({
    where: {
      enabled: true,
      credentialsEnc: { not: null },
      expiryNotifiedAt: null,
      OR: [
        { signInExpiresAt: { lte: new Date(now.getTime() + 7 * DAY) } },
        { signInExpiresAt: null, tokenExpiresAt: { lte: new Date(now.getTime() + 7 * DAY) } },
      ],
    },
    take: 100,
  });
  const out: {
    accountId: string;
    name: string;
    platform: SocialPlatform;
    end: Date;
    userIds: string[];
  }[] = [];
  for (const a of rows) {
    const s = signInStatus(a, now);
    if (s.state !== 'expiring' || !s.end) continue;
    const claim = await deps.prisma.socialAccount.updateMany({
      where: { id: a.id, expiryNotifiedAt: null },
      data: { expiryNotifiedAt: now },
    });
    if (!claim.count) continue;
    const users = await deps.prisma.user.findMany({
      where: {
        organizationId: a.organizationId,
        status: 'active',
        deletedAt: null,
        roles: {
          some: { role: { permissions: { some: { permissionKey: 'social_account.manage' } } } },
        },
      },
      select: { id: true },
    });
    out.push({
      accountId: a.id,
      name: a.name,
      platform: a.platform,
      end: s.end,
      userIds: users.map((u) => u.id),
    });
  }
  return out;
}
