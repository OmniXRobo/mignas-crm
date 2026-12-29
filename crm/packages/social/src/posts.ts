import { randomBytes } from 'node:crypto';
import { appendAudit, type Prisma } from '@flydesk/db';
import {
  nextPlanSlot,
  type PostType,
  SOCIAL_PLATFORM_INFO,
  type SocialPlatform,
} from '@flydesk/shared';
import { adapterFor } from './adapters/index.js';
import {
  AiQuotaError,
  cutImage,
  drawImage,
  generationSize,
  loadAiSettings,
  usageRecorder,
  writeDraft,
} from './ai.js';
import { holdText, loadProtectionSettings, openHold, openHolds } from './group-engine.js';
import { failureKind, holdKindForError, retryAfter } from './failures.js';
import { SocialApiError } from './http.js';
import { accessToken } from './oauth.js';
import type { AccountRow, SocialDeps } from './types.js';

type Tx = Prisma.TransactionClient;

export const MAX_DRAFT_ATTEMPTS = 3;

/** Accounts a post can go to: enabled, of this business, on a platform that publishes. */
export async function publishableAccounts(
  db: Tx | SocialDeps['prisma'],
  organizationId: string,
  ids: string[],
): Promise<{ id: string; platform: SocialPlatform }[]> {
  const rows = await db.socialAccount.findMany({
    where: { id: { in: ids }, organizationId, enabled: true },
    select: { id: true, platform: true },
  });
  return rows.filter((r) => SOCIAL_PLATFORM_INFO[r.platform].publish);
}

/** A new post waiting for the AI, with one target per account. */
export async function createPost(
  tx: Tx,
  input: {
    organizationId: string;
    brief: string;
    accounts: { id: string; platform: SocialPlatform }[];
    scheduledFor: Date;
    withImage: boolean;
    source: 'manual' | 'plan';
    planId?: string | null;
    createdBy?: string | null;
  },
): Promise<string> {
  const post = await tx.socialPost.create({
    data: {
      organizationId: input.organizationId,
      brief: input.brief,
      scheduledFor: input.scheduledFor,
      withImage: input.withImage,
      source: input.source,
      planId: input.planId ?? null,
      createdBy: input.createdBy ?? null,
      targets: {
        create: input.accounts.map((a) => ({
          organizationId: input.organizationId,
          accountId: a.id,
          platform: a.platform,
        })),
      },
    },
  });
  return post.id;
}

/** Storage key of a photo staff uploaded for a post (never replaced by the AI). */
export function ownPhotoKey(
  organizationId: string,
  postId: string,
  width: number,
  height: number,
  id: string,
): string {
  return `social/${organizationId}/${postId}/own-${String(width)}x${String(height)}-${id}.jpg`;
}

export function isOwnPhotoKey(key: string | null | undefined): boolean {
  return Boolean(key && /\/own-\d+x\d+-[^/]+\.jpg$/.test(key));
}

const errorText = (e: unknown) =>
  e instanceof SocialApiError ? e.message : `Unexpected error: ${String(e).slice(0, 300)}`;

/**
 * Posting plans: for every slot that falls within the business's preparation time, a post is
 * created for the plan's next topic. Each slot is drafted once (plans remember the last one).
 */
export async function sweepPlans(deps: SocialDeps, now = new Date()): Promise<{ created: number }> {
  let created = 0;
  const plans = await deps.prisma.socialPlan.findMany({
    where: { enabled: true, deletedAt: null },
  });
  for (const plan of plans) {
    if (!plan.topics.length) continue;
    const ai = await loadAiSettings(deps.prisma, plan.organizationId);
    const horizon = now.getTime() + ai.prepareHours * 3_600_000;
    let after = plan.lastSlotAt && plan.lastSlotAt > now ? plan.lastSlotAt : now;
    let topic = plan.nextTopic;
    for (let i = 0; i < 14; i++) {
      const slot = nextPlanSlot(plan, after);
      if (!slot || slot.getTime() > horizon) break;
      const accounts = await publishableAccounts(deps.prisma, plan.organizationId, plan.accountIds);
      const brief = plan.topics[topic % plan.topics.length] ?? plan.topics[0] ?? '';
      const ok = await deps.prisma.$transaction(async (tx) => {
        // Claim the slot first so two workers never draft it twice.
        const claim = await tx.socialPlan.updateMany({
          where: { id: plan.id, OR: [{ lastSlotAt: null }, { lastSlotAt: { lt: slot } }] },
          data: { lastSlotAt: slot, nextTopic: topic + 1 },
        });
        if (!claim.count || !accounts.length) return false;
        const id = await createPost(tx, {
          organizationId: plan.organizationId,
          brief,
          accounts,
          scheduledFor: slot,
          withImage: plan.withImage,
          source: 'plan',
          planId: plan.id,
        });
        await appendAudit(tx, {
          organizationId: plan.organizationId,
          actorType: 'system',
          action: 'social_post.planned',
          entityType: 'social_post',
          entityId: id,
          metadata: { planId: plan.id, scheduledFor: slot.toISOString() },
        });
        return true;
      });
      if (ok) created++;
      topic++;
      after = slot;
    }
  }
  return { created };
}

/**
 * Drafts waiting posts: the text model writes a caption per platform and the image prompt; the
 * image model draws one picture per distinct size, cut exactly to each platform's size. The post
 * then waits for approval. Failures retry with a growing pause, then stop as `draft_failed`.
 */
export async function sweepGenerate(
  deps: SocialDeps,
  now = new Date(),
): Promise<{ drafted: number; failed: number }> {
  const fetcher = deps.fetch ?? fetch;
  const result = { drafted: 0, failed: 0 };
  const posts = await deps.prisma.socialPost.findMany({
    where: { status: 'generating' },
    include: { targets: true },
    orderBy: { scheduledFor: 'asc' },
    take: 5,
  });
  for (const post of posts) {
    if (post.attempts > 0 && now.getTime() - post.updatedAt.getTime() < post.attempts * 60_000)
      continue;
    try {
      if (!post.targets.length)
        throw new SocialApiError('None of the chosen accounts can publish.');
      const s = await loadAiSettings(deps.prisma, post.organizationId);
      const platforms = [...new Set(post.targets.map((t) => t.platform))];
      const usage = usageRecorder(deps.prisma, post.organizationId, 'post');
      const draft = await writeDraft(fetcher, deps.keyring, s, post.brief, platforms, usage);

      // Photos staff uploaded stay; the AI only draws when no own photo is there and the admin
      // turned AI photos on (a paid service, never used without that choice).
      const ownPhotos = post.targets.some((t) => isOwnPhotoKey(t.imageKey));
      const wantsAiPhoto = post.withImage && !ownPhotos;
      const aiPhotosOff = wantsAiPhoto && s.imageProvider !== 'openai';
      const images = new Map<string, { key: string; width: number; height: number }>();
      if (wantsAiPhoto && !aiPhotosOff) {
        if (!deps.store)
          throw new SocialApiError('File storage (S3_*) is not configured on the server.');
        const sizes = new Map<string, { width: number; height: number }>();
        for (const t of post.targets) {
          const { width, height } = SOCIAL_PLATFORM_INFO[t.platform].image;
          sizes.set(`${String(width)}x${String(height)}`, { width, height });
        }
        for (const [k, { width, height }] of sizes) {
          const src = await drawImage(
            fetcher,
            deps.keyring,
            s,
            draft.imagePrompt,
            generationSize(s.imageModel, width, height),
            { onUsage: usage },
          );
          const jpeg = await cutImage(src, width, height);
          const key = `social/${post.organizationId}/${post.id}/${k}-${String(post.attempts)}.jpg`;
          await deps.store.put(key, jpeg, 'image/jpeg');
          images.set(k, { key, width, height });
        }
      }
      await deps.prisma.$transaction(async (tx) => {
        for (const t of post.targets) {
          const { width, height } = SOCIAL_PLATFORM_INFO[t.platform].image;
          const img = images.get(`${String(width)}x${String(height)}`);
          const keep = isOwnPhotoKey(t.imageKey);
          await tx.socialPostTarget.update({
            where: { id: t.id },
            data: {
              caption: draft.captions[t.platform] ?? '',
              ...(keep
                ? {}
                : {
                    imageKey: img?.key ?? null,
                    width: img?.width ?? null,
                    height: img?.height ?? null,
                  }),
            },
          });
        }
        await tx.socialPost.update({
          where: { id: post.id },
          data: {
            status: 'awaiting_approval',
            caption: draft.captions[platforms[0] ?? 'facebook'] ?? null,
            imagePrompt: draft.imagePrompt,
            error: aiPhotosOff
              ? 'AI photos are off in Settings > Social media: upload your own photo before approving.'
              : null,
            notifiedAt: null,
            version: { increment: 1 },
          },
        });
        await appendAudit(tx, {
          organizationId: post.organizationId,
          actorType: 'system',
          action: 'social_post.drafted',
          entityType: 'social_post',
          entityId: post.id,
        });
      });
      result.drafted++;
    } catch (e) {
      const attempts = post.attempts + 1;
      // Gemini's daily free quota will not come back before midnight Pacific: stop at once.
      const failed = attempts >= MAX_DRAFT_ATTEMPTS || (e instanceof AiQuotaError && e.daily);
      // Never lose work: a post that already had captions (asked to be made again) goes back to
      // waiting for approval with them; a new post stays a draft people can finish by hand.
      const kept = failed && post.targets.length > 0 && post.targets.every((t) => t.caption.trim());
      await deps.prisma.$transaction(async (tx) => {
        await tx.socialPost.update({
          where: { id: post.id },
          data: {
            attempts,
            error: errorText(e),
            ...(failed
              ? { status: kept ? 'awaiting_approval' : 'draft_failed', version: { increment: 1 } }
              : {}),
          },
        });
        if (failed)
          await appendAudit(tx, {
            organizationId: post.organizationId,
            actorType: 'system',
            action: 'social_post.draft_failed',
            entityType: 'social_post',
            entityId: post.id,
            outcome: 'failure',
            metadata: {
              quota: e instanceof AiQuotaError,
              keptPrevious: kept,
              reason: errorText(e).slice(0, 300),
            },
          });
      });
      if (failed) result.failed++;
    }
  }
  return result;
}

async function accountRow(deps: SocialDeps, id: string): Promise<AccountRow | null> {
  return deps.prisma.socialAccount.findUnique({
    where: { id },
    select: {
      id: true,
      organizationId: true,
      platform: true,
      externalId: true,
      name: true,
      handle: true,
      parentId: true,
      settings: true,
      pollState: true,
    },
  });
}

/**
 * Publishes approved posts whose time has come, on every target still pending. A target that
 * fails is tried again (three times, or six over an hour when the platform had a temporary
 * problem, ADR 0074), unless its sign-in expired.
 */
export async function sweepPublish(
  deps: SocialDeps,
  now = new Date(),
): Promise<{ published: number; failed: number }> {
  const fetcher = deps.fetch ?? fetch;
  const result = { published: 0, failed: 0 };
  const due = await deps.prisma.socialPost.findMany({
    where: {
      status: 'scheduled',
      scheduledFor: { lte: now },
      // Accounts with an open publishing hold (ADR 0054) wait; their posts are not picked up.
      // Accounts that publish through Buffer (ADR 0070, 0071) are sent by the Buffer queue, never here.
      targets: {
        some: {
          status: 'pending',
          account: { publishVia: 'direct', holds: { none: { resolvedAt: null } } },
          OR: [{ notBefore: null }, { notBefore: { lte: now } }],
        },
      },
    },
    select: { id: true },
    orderBy: { scheduledFor: 'asc' },
    take: 10,
  });
  for (const { id } of due) {
    const claim = await deps.prisma.socialPost.updateMany({
      where: { id, status: 'scheduled' },
      data: { status: 'publishing' },
    });
    if (!claim.count) continue;
    const post = await deps.prisma.socialPost.findUniqueOrThrow({
      where: { id },
      include: { targets: true },
    });
    const holds = await openHolds(deps.prisma, post.organizationId);
    const viaBuffer = new Set(
      (
        await deps.prisma.socialAccount.findMany({
          where: { id: { in: post.targets.map((t) => t.accountId) }, publishVia: 'buffer' },
          select: { id: true },
        })
      ).map((a) => a.id),
    );
    for (const t of post.targets) {
      if (t.status !== 'pending') continue;
      if (viaBuffer.has(t.accountId)) continue;
      if (holds.accounts.has(t.accountId)) continue;
      if (t.notBefore && t.notBefore > now) continue;
      try {
        const adapter = adapterFor(t.platform);
        if (!adapter?.publish)
          throw new SocialApiError(
            `${SOCIAL_PLATFORM_INFO[t.platform].label} cannot publish posts.`,
          );
        const account = await accountRow(deps, t.accountId);
        if (!account) throw new SocialApiError('The account was removed.');
        const parent = account.parentId ? await accountRow(deps, account.parentId) : null;
        const token = await accessToken(deps, account.id);
        let image: { bytes: Uint8Array; publicUrl: string | null } | null = null;
        let video: { bytes: Uint8Array; publicUrl: string | null; mimeType: string } | null = null;
        if (t.videoKey) {
          if (!adapter.publishesVideo)
            throw new SocialApiError(
              `${SOCIAL_PLATFORM_INFO[t.platform].label} videos are published by hand.`,
            );
          if (!deps.store) throw new SocialApiError('File storage (S3_*) is not configured.');
          const bytes = await deps.store.bytes(t.videoKey);
          let publicUrl: string | null = null;
          if (deps.publicApiUrl) {
            const publicToken = randomBytes(24).toString('base64url');
            await deps.prisma.socialPostTarget.update({
              where: { id: t.id },
              data: { publicToken },
            });
            publicUrl = `${deps.publicApiUrl.replace(/\/$/, '')}/social/media/${publicToken}.mp4`;
          }
          video = { bytes, publicUrl, mimeType: 'video/mp4' };
        } else if (t.imageKey) {
          if (!deps.store) throw new SocialApiError('File storage (S3_*) is not configured.');
          const bytes = await deps.store.bytes(t.imageKey);
          let publicUrl: string | null = null;
          if (deps.publicApiUrl) {
            const publicToken = randomBytes(24).toString('base64url');
            await deps.prisma.socialPostTarget.update({
              where: { id: t.id },
              data: { publicToken },
            });
            publicUrl = `${deps.publicApiUrl.replace(/\/$/, '')}/social/media/${publicToken}.jpg`;
          }
          image = { bytes, publicUrl };
        }
        // Multi-photo posts and carousels (ADR 0062): the other photos, served under the same
        // short-lived name with their number (Instagram fetches carousel items by address).
        const extraImages: { bytes: Uint8Array; publicUrl: string | null }[] = [];
        if (t.extraImageKeys.length && image) {
          if (!deps.store) throw new SocialApiError('File storage (S3_*) is not configured.');
          const base = image.publicUrl?.replace(/\.jpg$/, '') ?? null;
          for (const [i, key] of t.extraImageKeys.entries())
            extraImages.push({
              bytes: await deps.store.bytes(key),
              publicUrl: base ? `${base}-${String(i + 1)}.jpg` : null,
            });
        }
        const r = await adapter.publish(
          { deps, fetch: fetcher, account, parent, token },
          {
            caption: t.caption,
            image,
            video,
            postType: (t.postType as PostType | null) ?? null,
            extraImages,
            title: post.brief,
          },
        );
        await deps.prisma.socialPostTarget.update({
          where: { id: t.id },
          data: {
            status: 'published',
            externalId: r.externalId,
            url: r.url,
            error: r.note ?? null,
            failureKind: null,
            publishedAt: new Date(),
            publicToken: null,
            attempts: { increment: 1 },
          },
        });
        if (post.contentId)
          await deps.prisma.socialContent.update({
            where: { id: post.contentId },
            data: { publishCount: { increment: 1 }, lastPublishedAt: new Date() },
          });
        result.published++;
      } catch (e) {
        const attempts = t.attempts + 1;
        // Account protection (ADR 0054): a warning sign from the platform pauses the account at
        // once. The target waits, unsent, until an administrator confirms and resumes.
        const holdKind = holdKindForError(e);
        if (holdKind) {
          await deps.prisma.$transaction(async (tx) => {
            await tx.socialPostTarget.update({
              where: { id: t.id },
              data: { attempts, error: errorText(e), publicToken: null },
            });
            await tx.socialAccount.update({
              where: { id: t.accountId },
              data: { lastError: errorText(e), lastErrorAt: new Date() },
            });
            await openHold(tx, {
              organizationId: post.organizationId,
              scope: 'account',
              accountId: t.accountId,
              kind: holdKind,
              message: holdText(holdKind, errorText(e).slice(0, 300)),
            });
          });
          holds.accounts.set(t.accountId, holdKind);
          continue;
        }
        const expired = e instanceof SocialApiError && e.authExpired;
        const again = expired ? null : retryAfter(e, attempts, now);
        const final = again === null;
        await deps.prisma.socialPostTarget.update({
          where: { id: t.id },
          data: {
            attempts,
            error: errorText(e),
            publicToken: null,
            failureKind: failureKind(e),
            notBefore: again,
            ...(final ? { status: 'failed' } : {}),
          },
        });
        // An expired sign-in shows on the account, so Settings asks for it to be connected again.
        if (expired)
          await deps.prisma.socialAccount.update({
            where: { id: t.accountId },
            data: { lastError: errorText(e), lastErrorAt: new Date() },
          });
        if (final) {
          result.failed++;
          await pauseAfterFailures(deps, post.organizationId, t.accountId, now);
        }
      }
    }
    await settlePost(deps.prisma, id);
  }
  return result;
}

/**
 * Sets a post's status from its targets once something changed: still `scheduled` while any
 * target waits (on the direct sweep or in the Buffer queue, ADR 0070), else published, partly
 * published or failed, with the audit entry and the failure alert.
 */
export async function settlePost(prisma: SocialDeps['prisma'], id: string): Promise<string> {
  const targets = await prisma.socialPostTarget.findMany({
    where: { postId: id },
    select: { status: true },
  });
  const post = await prisma.socialPost.findUniqueOrThrow({
    where: { id },
    select: { organizationId: true, status: true },
  });
  // A post someone rejected or cancelled stays so.
  if (post.status === 'rejected') return post.status;
  const pending = targets.some((t) => t.status === 'pending');
  const done = targets.filter((t) => t.status === 'published').length;
  const status = pending
    ? 'scheduled'
    : done === targets.length
      ? 'published'
      : done > 0
        ? 'partly_published'
        : 'failed';
  await prisma.$transaction(async (tx) => {
    await tx.socialPost.update({
      where: { id },
      data: {
        status,
        ...(pending ? {} : { version: { increment: 1 } }),
        // A failure is told to the people who publish (claimFailureAlerts).
        ...(status === 'failed' || status === 'partly_published' ? { notifiedAt: null } : {}),
      },
    });
    if (!pending)
      await appendAudit(tx, {
        organizationId: post.organizationId,
        actorType: 'system',
        action: `social_post.${status}`,
        entityType: 'social_post',
        entityId: id,
        outcome: status === 'failed' ? 'failure' : 'success',
      });
  });
  return status;
}

/**
 * Several failed publications in a row pause the account (ADR 0054). Only failures that may
 * repeat for the next post count (ADR 0074): not a post the platform does not accept (its size,
 * format or length), and none from before the last pause ended or the last post that worked.
 */
async function pauseAfterFailures(
  deps: SocialDeps,
  organizationId: string,
  accountId: string,
  now: Date,
): Promise<void> {
  const settings = await loadProtectionSettings(deps.prisma, organizationId);
  const [lastHold, lastGood] = await Promise.all([
    deps.prisma.socialPublishingHold.findFirst({
      where: { accountId, resolvedAt: { not: null } },
      orderBy: { resolvedAt: 'desc' },
      select: { resolvedAt: true },
    }),
    deps.prisma.socialPostTarget.findFirst({
      where: { accountId, status: 'published', publishedAt: { not: null } },
      orderBy: { publishedAt: 'desc' },
      select: { publishedAt: true },
    }),
  ]);
  const since = new Date(
    Math.max(
      now.getTime() - 86_400_000,
      lastHold?.resolvedAt?.getTime() ?? 0,
      lastGood?.publishedAt?.getTime() ?? 0,
    ),
  );
  const failed = await deps.prisma.socialPostTarget.count({
    where: {
      accountId,
      status: 'failed',
      updatedAt: { gt: since },
      failureKind: { in: ['transient', 'account'] },
    },
  });
  if (failed < settings.pauseAfterProblems) return;
  await deps.prisma.$transaction(async (tx) => {
    const last = await tx.socialPostTarget.findFirst({
      where: { accountId, status: 'failed', failureKind: { in: ['transient', 'account'] } },
      orderBy: { updatedAt: 'desc' },
      select: { error: true },
    });
    await openHold(tx, {
      organizationId,
      scope: 'account',
      accountId,
      kind: 'failures',
      message: holdText(
        'failures',
        `${String(failed)} failed, the last with: ${(last?.error ?? '').slice(0, 300)}`,
      ),
    });
  });
}

/** Posts that wait for approval and whose approvers have not been told yet, with those people. */
export async function claimApprovalAlerts(
  deps: Pick<SocialDeps, 'prisma'>,
  now = new Date(),
): Promise<{ postId: string; organizationId: string; brief: string; userIds: string[] }[]> {
  const posts = await deps.prisma.socialPost.findMany({
    where: { status: 'awaiting_approval', notifiedAt: null },
    select: { id: true, organizationId: true, brief: true },
    take: 50,
  });
  const out: { postId: string; organizationId: string; brief: string; userIds: string[] }[] = [];
  for (const p of posts) {
    const claim = await deps.prisma.socialPost.updateMany({
      where: { id: p.id, notifiedAt: null },
      data: { notifiedAt: now },
    });
    if (!claim.count) continue;
    const users = await deps.prisma.user.findMany({
      where: {
        organizationId: p.organizationId,
        status: 'active',
        deletedAt: null,
        roles: {
          some: { role: { permissions: { some: { permissionKey: 'social_post.approve' } } } },
        },
      },
      select: { id: true },
    });
    out.push({
      postId: p.id,
      organizationId: p.organizationId,
      brief: p.brief,
      userIds: users.map((u) => u.id),
    });
  }
  return out;
}

/**
 * Posts left "publishing" by a worker that stopped mid-way (a restart or deployment) go back to
 * "scheduled" after 15 minutes. Targets that already went out stay published and are not sent
 * again; only the pending ones are tried.
 */
export async function recoverStuckPublishing(
  deps: Pick<SocialDeps, 'prisma'>,
  now = new Date(),
): Promise<{ recovered: number }> {
  const r = await deps.prisma.socialPost.updateMany({
    where: { status: 'publishing', updatedAt: { lt: new Date(now.getTime() - 15 * 60_000) } },
    data: { status: 'scheduled' },
  });
  return { recovered: r.count };
}

/** Posts that failed (or partly) in the last day whose publishers were not told yet. */
export async function claimFailureAlerts(
  deps: Pick<SocialDeps, 'prisma'>,
  now = new Date(),
): Promise<{ postId: string; title: string; userIds: string[] }[]> {
  const posts = await deps.prisma.socialPost.findMany({
    where: {
      status: { in: ['failed', 'partly_published'] },
      notifiedAt: null,
      updatedAt: { gt: new Date(now.getTime() - 86_400_000) },
    },
    select: { id: true, organizationId: true, brief: true, createdBy: true },
    take: 50,
  });
  const out: { postId: string; title: string; userIds: string[] }[] = [];
  for (const p of posts) {
    const claim = await deps.prisma.socialPost.updateMany({
      where: { id: p.id, notifiedAt: null },
      data: { notifiedAt: now },
    });
    if (!claim.count) continue;
    const approvers = await deps.prisma.user.findMany({
      where: {
        organizationId: p.organizationId,
        status: 'active',
        deletedAt: null,
        roles: {
          some: { role: { permissions: { some: { permissionKey: 'social_post.approve' } } } },
        },
      },
      select: { id: true },
    });
    const ids = new Set(approvers.map((u) => u.id));
    if (p.createdBy) ids.add(p.createdBy);
    out.push({ postId: p.id, title: p.brief, userIds: [...ids] });
  }
  return out;
}
