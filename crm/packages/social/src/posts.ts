import { randomBytes } from 'node:crypto';
import { appendAudit, type Prisma } from '@flydesk/db';
import { nextPlanSlot, SOCIAL_PLATFORM_INFO, type SocialPlatform } from '@flydesk/shared';
import { adapterFor } from './adapters/index.js';
import {
  AiQuotaError,
  cutImage,
  drawImage,
  generationSize,
  loadAiSettings,
  writeDraft,
} from './ai.js';
import { SocialApiError } from './http.js';
import { accessToken } from './oauth.js';
import type { AccountRow, SocialDeps } from './types.js';

type Tx = Prisma.TransactionClient;

export const MAX_DRAFT_ATTEMPTS = 3;
export const MAX_PUBLISH_ATTEMPTS = 3;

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
      const draft = await writeDraft(fetcher, deps.keyring, s, post.brief, platforms);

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
 * fails is tried again on the next sweeps (up to three times), unless its sign-in expired.
 */
export async function sweepPublish(
  deps: SocialDeps,
  now = new Date(),
): Promise<{ published: number; failed: number }> {
  const fetcher = deps.fetch ?? fetch;
  const result = { published: 0, failed: 0 };
  const due = await deps.prisma.socialPost.findMany({
    where: { status: 'scheduled', scheduledFor: { lte: now } },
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
    for (const t of post.targets) {
      if (t.status !== 'pending') continue;
      if (t.attempts > 0 && now.getTime() - t.updatedAt.getTime() < t.attempts * 60_000) continue;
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
        if (t.imageKey) {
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
        const r = await adapter.publish(
          { deps, fetch: fetcher, account, parent, token },
          { caption: t.caption, image },
        );
        await deps.prisma.socialPostTarget.update({
          where: { id: t.id },
          data: {
            status: 'published',
            externalId: r.externalId,
            url: r.url,
            error: null,
            publishedAt: new Date(),
            publicToken: null,
            attempts: { increment: 1 },
          },
        });
        result.published++;
      } catch (e) {
        const attempts = t.attempts + 1;
        const final =
          attempts >= MAX_PUBLISH_ATTEMPTS || (e instanceof SocialApiError && e.authExpired);
        await deps.prisma.socialPostTarget.update({
          where: { id: t.id },
          data: {
            attempts,
            error: errorText(e),
            publicToken: null,
            ...(final ? { status: 'failed' } : {}),
          },
        });
        if (final) result.failed++;
      }
    }
    const targets = await deps.prisma.socialPostTarget.findMany({
      where: { postId: id },
      select: { status: true },
    });
    const pending = targets.some((t) => t.status === 'pending');
    const done = targets.filter((t) => t.status === 'published').length;
    const status = pending
      ? 'scheduled'
      : done === targets.length
        ? 'published'
        : done > 0
          ? 'partly_published'
          : 'failed';
    await deps.prisma.$transaction(async (tx) => {
      await tx.socialPost.update({
        where: { id },
        data: { status, ...(pending ? {} : { version: { increment: 1 } }) },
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
  }
  return result;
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
