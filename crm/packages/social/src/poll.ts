import type { Prisma } from '@flydesk/db';
import { adapterFor } from './adapters/index.js';
import { call, SocialApiError } from './http.js';
import { fileEvent } from './ingest.js';
import { accessToken, isLinkedInProfile } from './oauth.js';
import type { SocialDeps } from './types.js';

/**
 * Reads comments and DMs on each platform's own interval: YouTube, X and LinkedIn have no
 * webhooks for them, and Facebook and Instagram are read too so the inbox fills even when Meta's
 * webhooks do not arrive (ADR 0052). Errors are kept on the account for the settings screen; a
 * poll clears only an error a poll left, never a publishing error.
 */
export async function sweepPoll(
  deps: SocialDeps,
  now = new Date(),
): Promise<{ accounts: number; messages: number; errors: number }> {
  const fetcher = deps.fetch ?? fetch;
  const result = { accounts: 0, messages: 0, errors: 0 };
  const accounts = await deps.prisma.socialAccount.findMany({
    where: {
      enabled: true,
      platform: { in: ['youtube', 'x', 'linkedin', 'facebook', 'instagram'] },
      // Instagram accounts use their Facebook Page's token.
      OR: [{ credentialsEnc: { not: null } }, { parentId: { not: null } }],
    },
  });
  for (const a of accounts) {
    const adapter = adapterFor(a.platform);
    if (!adapter?.poll) continue;
    // LinkedIn keeps a member's comments for partners (r_member_social): nothing to read.
    if (isLinkedInProfile(a)) continue;
    const every = (adapter.pollEveryMin ?? 10) * 60_000;
    if (a.lastPolledAt && now.getTime() - a.lastPolledAt.getTime() < every) continue;
    result.accounts++;
    try {
      let pollState = a.pollState;
      if (a.platform === 'linkedin') {
        // Comments are read on what the CRM published there in the last 30 days.
        const posts = await deps.prisma.socialPostTarget.findMany({
          where: {
            accountId: a.id,
            status: 'published',
            externalId: { not: null },
            publishedAt: { gt: new Date(now.getTime() - 30 * 86_400_000) },
          },
          select: { externalId: true },
          take: 30,
        });
        pollState = { postUrns: posts.map((p) => p.externalId).filter(Boolean) };
      }
      const parent = a.parentId
        ? await deps.prisma.socialAccount.findUnique({ where: { id: a.parentId } })
        : null;
      if (a.parentId && !parent?.enabled) continue;
      const token = await accessToken(deps, a.id);
      const r = await adapter.poll({
        deps,
        fetch: fetcher,
        account: { ...a, pollState },
        parent,
        token,
      });
      for (const e of r.events) {
        if (await fileEvent(deps.prisma, a, e)) result.messages++;
      }
      if (r.problem) result.errors++;
      // A poll's own error carries the poll's time; anything else (publishing) is left alone.
      const pollError =
        a.lastErrorAt !== null &&
        a.lastPolledAt !== null &&
        a.lastErrorAt.getTime() === a.lastPolledAt.getTime();
      await deps.prisma.socialAccount.update({
        where: { id: a.id },
        data: {
          lastPolledAt: now,
          pollState: r.state as Prisma.InputJsonObject,
          ...(r.problem
            ? { lastError: r.problem, lastErrorAt: now }
            : pollError || !a.lastError
              ? { lastError: null, lastErrorAt: null }
              : {}),
        },
      });
    } catch (e) {
      result.errors++;
      await deps.prisma.socialAccount.update({
        where: { id: a.id },
        data: {
          lastPolledAt: now,
          lastError: e instanceof SocialApiError ? e.message : String(e).slice(0, 300),
          lastErrorAt: now,
        },
      });
    }
  }
  return result;
}

/**
 * Messenger and Instagram webhooks carry only the person's id; their name is asked for once
 * (GET /{psid}?fields=name, GET /{igsid}?fields=name,username with the Page token).
 */
export async function sweepProfiles(deps: SocialDeps): Promise<{ named: number }> {
  const fetcher = deps.fetch ?? fetch;
  const threads = await deps.prisma.socialThread.findMany({
    where: {
      kind: 'dm',
      participantName: null,
      participantId: { not: null },
      account: { platform: { in: ['facebook', 'instagram'] }, enabled: true },
    },
    include: { account: { select: { id: true, platform: true } } },
    take: 20,
  });
  let named = 0;
  for (const t of threads) {
    const ig = t.account.platform === 'instagram';
    let name: string | null = null;
    let handle: string | null = null;
    try {
      const token = await accessToken(deps, t.account.id);
      const r = await call<{ name?: string; username?: string }>(
        fetcher,
        'Meta',
        `${deps.graphBase.replace(/\/$/, '')}/${deps.graphVersion}/${t.participantId ?? ''}?fields=${ig ? 'name,username' : 'name'}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      name = r.data.name ?? (r.data.username ? `@${r.data.username}` : null);
      handle = r.data.username ? `@${r.data.username}` : null;
    } catch {
      // Not allowed or gone: show the platform's generic name instead of asking again.
    }
    await deps.prisma.socialThread.update({
      where: { id: t.id },
      data: {
        participantName: name ?? (ig ? 'Instagram user' : 'Facebook user'),
        ...(handle ? { participantHandle: handle } : {}),
      },
    });
    named++;
  }
  return { named };
}
