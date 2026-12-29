import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import {
  aiView,
  createPost,
  cutImage,
  isOwnPhotoKey,
  loadAiSettings,
  ownPhotoKey,
  publishableAccounts,
  readOwnPhoto,
  SocialApiError,
} from '@flydesk/social';
import {
  nextPlanSlot,
  scopeFilter,
  SOCIAL_PLATFORM_INFO,
  xCaptionProblem,
  type socialPlanInputSchema,
  type SocialPlanView,
  type socialPostDecisionSchema,
  type socialPostInputSchema,
  type socialPostPatchSchema,
  type socialPostQuerySchema,
  type SocialPostStatus,
  type SocialPostsView,
  type SocialPostView,
} from '@flydesk/shared';
import type { Response } from 'express';
import { uuidv7 } from 'uuidv7';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { sendStoredFile } from '../common/send-file.js';
import { MediaService } from '../media/media.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MANAGEMENT, hiddenUserIds } from '../users/founder-privacy.js';
import { SocialBufferService } from './social-buffer.service.js';

const include = {
  targets: { include: { account: { select: { name: true } } }, orderBy: { createdAt: 'asc' } },
  plan: { select: { name: true } },
} as const;
type PostRow = Prisma.SocialPostGetPayload<{ include: typeof include }>;

const STATUS_FILTER: Record<string, SocialPostStatus[] | null> = {
  waiting: ['generating', 'draft_failed', 'awaiting_approval'],
  upcoming: ['scheduled', 'publishing'],
  done: ['published', 'partly_published', 'failed', 'rejected', 'manual'],
  all: null,
};

/** Posts that are still only drafts and may be edited, regenerated or deleted. */
const EDITABLE: ReadonlySet<string> = new Set(['awaiting_approval', 'draft_failed', 'rejected']);

/** Posts whose photo may be uploaded or removed (also while the AI writes the captions). */
const PHOTO_EDITABLE: ReadonlySet<string> = new Set([...EDITABLE, 'generating']);

/** A photo uploaded with a post (multer's file). */
export interface UploadedPostPhoto {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

/**
 * AI social posts (ADR 0047): someone with `social_post.create` asks for a post (or a plan makes
 * one), the worker drafts it, someone with `social_post.approve` approves it, and the worker
 * publishes it at its time. Nothing publishes without approval.
 */
@Injectable()
export class SocialPostsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
    private readonly buffer: SocialBufferService,
  ) {}

  private canCreate(actor: StaffActor): boolean {
    return Boolean(scopeFilter(actor, 'social_post.create'));
  }
  private canApprove(actor: StaffActor): boolean {
    return Boolean(scopeFilter(actor, 'social_post.approve'));
  }
  private reader(actor: StaffActor): void {
    if (!this.canCreate(actor) && !this.canApprove(actor)) throw Problem.forbidden();
  }

  private async names(actor: StaffActor, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const [users, hidden] = await Promise.all([
      this.prisma.db.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, displayName: true },
      }),
      hiddenUserIds(this.prisma, actor),
    ]);
    return new Map(users.map((u) => [u.id, hidden.includes(u.id) ? MANAGEMENT : u.displayName]));
  }

  private view(p: PostRow, names: Map<string, string>): SocialPostView {
    return {
      id: p.id,
      status: p.status as SocialPostStatus,
      source: p.source === 'plan' ? 'plan' : 'manual',
      planName: p.plan?.name ?? null,
      brief: p.brief,
      withImage: p.withImage,
      scheduledFor: p.scheduledFor.toISOString(),
      error: p.error,
      createdBy: p.createdBy ? (names.get(p.createdBy) ?? null) : null,
      decidedBy: p.decidedBy ? (names.get(p.decidedBy) ?? null) : null,
      decidedAt: p.decidedAt?.toISOString() ?? null,
      rejectReason: p.rejectReason,
      version: p.version,
      createdAt: p.createdAt.toISOString(),
      targets: p.targets.map((t) => ({
        id: t.id,
        accountId: t.accountId,
        accountName: t.account.name,
        platform: t.platform,
        caption: t.caption,
        captionMax: SOCIAL_PLATFORM_INFO[t.platform].captionMax,
        hasImage: Boolean(t.imageKey),
        ownPhoto: isOwnPhotoKey(t.imageKey),
        width: t.width,
        height: t.height,
        status:
          t.status === 'published' || t.status === 'failed' || t.status === 'skipped'
            ? t.status
            : 'pending',
        url: t.url,
        error: t.error,
        publishedAt: t.publishedAt?.toISOString() ?? null,
      })),
    };
  }

  private async views(actor: StaffActor, rows: PostRow[]): Promise<SocialPostView[]> {
    const ids = rows
      .flatMap((r) => [r.createdBy, r.decidedBy])
      .filter((x): x is string => Boolean(x));
    const names = await this.names(actor, [...new Set(ids)]);
    return rows.map((r) => this.view(r, names));
  }

  async list(
    actor: StaffActor,
    q: z.output<typeof socialPostQuerySchema>,
  ): Promise<SocialPostsView> {
    this.reader(actor);
    const org = actor.organizationId;
    const statuses = STATUS_FILTER[q.status] ?? null;
    const [rows, accounts, ai] = await Promise.all([
      this.prisma.db.socialPost.findMany({
        where: { organizationId: org, ...(statuses ? { status: { in: statuses } } : {}) },
        include,
        orderBy: { scheduledFor: q.status === 'done' ? 'desc' : 'asc' },
        take: 200,
      }),
      this.prisma.db.socialAccount.findMany({
        where: { organizationId: org, enabled: true },
        select: { id: true, name: true, platform: true },
        orderBy: [{ platform: 'asc' }, { name: 'asc' }],
      }),
      loadAiSettings(this.prisma.db, org),
    ]);
    return {
      posts: await this.views(actor, rows),
      accounts: accounts.filter((a) => SOCIAL_PLATFORM_INFO[a.platform].publish),
      aiReady: aiView(ai).ready,
      can: { create: this.canCreate(actor), approve: this.canApprove(actor) },
    };
  }

  private async row(actor: StaffActor, id: string): Promise<PostRow> {
    const p = await this.prisma.db.socialPost.findFirst({
      where: { id, organizationId: actor.organizationId },
      include,
    });
    if (!p) throw Problem.notFound();
    return p;
  }

  async get(actor: StaffActor, id: string): Promise<SocialPostView> {
    this.reader(actor);
    const [v] = await this.views(actor, [await this.row(actor, id)]);
    if (!v) throw Problem.notFound();
    return v;
  }

  async create(
    actor: StaffActor,
    input: z.output<typeof socialPostInputSchema>,
  ): Promise<SocialPostView> {
    if (!this.canCreate(actor)) throw Problem.forbidden();
    // X channels through Buffer can be kept to the people assigned to them (ADR 0070).
    await this.buffer.assertMayPublish(actor, input.accountIds);
    const accounts = await publishableAccounts(
      this.prisma.db,
      actor.organizationId,
      input.accountIds,
    );
    if (!accounts.length)
      throw Problem.validation([
        { path: 'accountIds', message: 'Choose accounts that can publish posts.' },
      ]);
    const ai = aiView(await loadAiSettings(this.prisma.db, actor.organizationId));
    if (!ai.ready.text)
      throw Problem.notConfigured(
        'Add the AI keys in Settings > Social media before asking for posts.',
      );
    if (input.withImage && !ai.ready.image)
      throw Problem.validation([
        {
          path: 'withImage',
          message:
            ai.imageProvider === 'openai'
              ? 'Add the OpenAI key in Settings > Social media for AI photos, or upload your own photo.'
              : 'AI photos are off in Settings > Social media. Upload your own photo instead.',
        },
      ]);
    const id = await this.prisma.db.$transaction(async (tx) => {
      const postId = await createPost(tx, {
        organizationId: actor.organizationId,
        brief: input.brief,
        accounts,
        scheduledFor: new Date(input.scheduledFor),
        withImage: input.withImage,
        source: 'manual',
        createdBy: actor.userId,
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: 'social_post.requested',
        entityType: 'social_post',
        entityId: postId,
        metadata: { accounts: accounts.length, scheduledFor: input.scheduledFor },
      });
      return postId;
    });
    return this.get(actor, id);
  }

  /** Caption and time edits while the post is a draft. */
  async patch(
    actor: StaffActor,
    id: string,
    input: z.output<typeof socialPostPatchSchema>,
  ): Promise<SocialPostView> {
    if (!this.canCreate(actor) && !this.canApprove(actor)) throw Problem.forbidden();
    const p = await this.row(actor, id);
    if (p.version !== input.version) throw Problem.conflict();
    if (!EDITABLE.has(p.status))
      throw Problem.conflict('Only drafts can be changed. This post is already scheduled or out.');
    if (input.submit && p.status !== 'draft_failed')
      throw Problem.conflict('Only a draft the AI could not finish can be sent for approval.');
    for (const c of input.captions ?? []) {
      const t = p.targets.find((x) => x.id === c.targetId);
      if (!t) throw Problem.validation([{ path: 'captions', message: 'Unknown account.' }]);
      const long = t.platform === 'x' ? xCaptionProblem(c.caption, { threads: false }) : null;
      if (long) throw Problem.validation([{ path: `captions.${c.targetId}`, message: long }]);
      if (t.platform !== 'x' && c.caption.length > SOCIAL_PLATFORM_INFO[t.platform].captionMax)
        throw Problem.validation([
          {
            path: `captions.${c.targetId}`,
            message: `${SOCIAL_PLATFORM_INFO[t.platform].label} takes at most ${String(SOCIAL_PLATFORM_INFO[t.platform].captionMax)} characters.`,
          },
        ]);
    }
    if (input.submit) {
      const edited = new Map((input.captions ?? []).map((c) => [c.targetId, c.caption]));
      for (const t of p.targets)
        if (!(edited.get(t.id) ?? t.caption).trim() && !t.imageKey)
          throw Problem.validation([
            { path: `captions.${t.id}`, message: `Write the ${t.account.name} caption first.` },
          ]);
    }
    await this.prisma.db.$transaction(async (tx) => {
      const bumped = await tx.socialPost.updateMany({
        where: { id, version: input.version },
        data: {
          version: { increment: 1 },
          ...(input.scheduledFor ? { scheduledFor: new Date(input.scheduledFor) } : {}),
          ...(input.submit
            ? { status: 'awaiting_approval', error: null, notifiedAt: null, attempts: 0 }
            : {}),
        },
      });
      if (!bumped.count) throw Problem.conflict();
      for (const c of input.captions ?? [])
        await tx.socialPostTarget.update({
          where: { id: c.targetId },
          data: { caption: c.caption },
        });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: 'social_post.edited',
        entityType: 'social_post',
        entityId: id,
        metadata: {
          captions: input.captions?.length ?? 0,
          scheduledFor: input.scheduledFor ?? null,
          ...(input.submit ? { submittedForApproval: true } : {}),
        },
      });
    });
    return this.get(actor, id);
  }

  /** Approve (it publishes at its time; at once if that has passed) or reject. */
  async decide(
    actor: StaffActor,
    id: string,
    input: z.output<typeof socialPostDecisionSchema>,
  ): Promise<SocialPostView> {
    if (!this.canApprove(actor)) throw Problem.forbidden();
    const p = await this.row(actor, id);
    if (p.version !== input.version) throw Problem.conflict();
    if (input.decision === 'approve' && p.status !== 'awaiting_approval')
      throw Problem.conflict('Only a ready draft can be approved.');
    if (input.decision === 'reject' && !['awaiting_approval', 'scheduled'].includes(p.status))
      throw Problem.conflict('This post can no longer be stopped.');
    if (input.decision === 'approve') {
      for (const t of p.targets) {
        if (!t.caption.trim() && !t.imageKey)
          throw Problem.validation([
            { path: 'captions', message: `The ${t.account.name} post is empty.` },
          ]);
        const long = t.platform === 'x' ? xCaptionProblem(t.caption, { threads: false }) : null;
        if (long) throw Problem.validation([{ path: `captions.${t.id}`, message: long }]);
        if (t.platform === 'instagram' && !t.imageKey)
          throw Problem.validation([
            {
              path: 'photo',
              message: `Instagram needs a photo: upload one for ${t.account.name}.`,
            },
          ]);
      }
    }
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.socialPost.updateMany({
        where: { id, version: input.version, status: p.status },
        data: {
          status: input.decision === 'approve' ? 'scheduled' : 'rejected',
          decidedBy: actor.userId,
          decidedAt: new Date(),
          rejectReason: input.decision === 'reject' ? (input.reason ?? null) : null,
          version: { increment: 1 },
        },
      });
      if (!r.count) throw Problem.conflict();
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: input.decision === 'approve' ? 'social_post.approved' : 'social_post.rejected',
        entityType: 'social_post',
        entityId: id,
        metadata: {
          scheduledFor: p.scheduledFor.toISOString(),
          ...(input.reason ? { reason: input.reason } : {}),
        },
      });
    });
    return this.get(actor, id);
  }

  /** Asks the AI for a fresh draft (new caption and image). */
  async regenerate(actor: StaffActor, id: string, version: number): Promise<SocialPostView> {
    if (!this.canCreate(actor)) throw Problem.forbidden();
    const p = await this.row(actor, id);
    if (p.version !== version) throw Problem.conflict();
    if (!EDITABLE.has(p.status)) throw Problem.conflict('Only drafts can be made again.');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialPost.update({
        where: { id },
        data: {
          status: 'generating',
          attempts: 0,
          error: null,
          decidedBy: null,
          decidedAt: null,
          rejectReason: null,
          version: { increment: 1 },
        },
      });
      await tx.socialPostTarget.updateMany({
        where: { postId: id },
        data: { status: 'pending', error: null, attempts: 0 },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: 'social_post.regenerate',
        entityType: 'social_post',
        entityId: id,
      });
    });
    return this.get(actor, id);
  }

  async remove(actor: StaffActor, id: string): Promise<void> {
    if (!this.canCreate(actor)) throw Problem.forbidden();
    const p = await this.row(actor, id);
    if (!EDITABLE.has(p.status) && p.status !== 'generating')
      throw Problem.conflict('Scheduled or published posts cannot be deleted; reject it first.');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialPost.delete({ where: { id } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: 'social_post.deleted',
        entityType: 'social_post',
        entityId: id,
        metadata: { brief: p.brief.slice(0, 200) },
      });
    });
  }

  /**
   * Staff's own photo for a post: virus-scanned, checked to be a picture, then cut to each
   * platform's recommended size. It replaces any AI photo, and the AI never replaces it.
   */
  async uploadPhoto(
    actor: StaffActor,
    id: string,
    version: number,
    file: UploadedPostPhoto,
  ): Promise<SocialPostView> {
    if (!this.canCreate(actor)) throw Problem.forbidden();
    const p = await this.row(actor, id);
    if (p.version !== version) throw Problem.conflict();
    if (!PHOTO_EDITABLE.has(p.status))
      throw Problem.conflict('The photo can only be changed while the post is a draft.');
    const store = this.media.storage();
    const bytes = new Uint8Array(file.buffer);
    await this.media.scan(bytes);
    let upright: Uint8Array;
    try {
      upright = await readOwnPhoto(bytes);
    } catch (e) {
      throw Problem.validation([
        { path: 'file', message: e instanceof SocialApiError ? e.message : 'Choose a photo.' },
      ]);
    }
    const cuts = new Map<string, { key: string; width: number; height: number }>();
    const batch = uuidv7();
    for (const t of p.targets) {
      const { width, height } = SOCIAL_PLATFORM_INFO[t.platform].image;
      const k = `${String(width)}x${String(height)}`;
      if (cuts.has(k)) continue;
      const key = ownPhotoKey(actor.organizationId, id, width, height, batch);
      await store.put(key, await cutImage(upright, width, height), 'image/jpeg');
      cuts.set(k, { key, width, height });
    }
    await this.prisma.db.$transaction(async (tx) => {
      const bumped = await tx.socialPost.updateMany({
        where: { id, version },
        data: { version: { increment: 1 } },
      });
      if (!bumped.count) throw Problem.conflict();
      for (const t of p.targets) {
        const { width, height } = SOCIAL_PLATFORM_INFO[t.platform].image;
        const c = cuts.get(`${String(width)}x${String(height)}`);
        if (c)
          await tx.socialPostTarget.update({
            where: { id: t.id },
            data: { imageKey: c.key, width: c.width, height: c.height },
          });
      }
      // A note that asked for a photo no longer applies.
      if (p.error?.startsWith('AI photos are off'))
        await tx.socialPost.update({ where: { id }, data: { error: null } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        action: 'social_post.photo_uploaded',
        entityType: 'social_post',
        entityId: id,
        metadata: { bytes: bytes.byteLength, sizes: [...cuts.keys()] },
      });
    });
    return this.get(actor, id);
  }

  /** Takes the photo off a draft (own or AI), so the post goes out as text. */
  async removePhoto(actor: StaffActor, id: string, version: number): Promise<SocialPostView> {
    if (!this.canCreate(actor)) throw Problem.forbidden();
    const p = await this.row(actor, id);
    if (p.version !== version) throw Problem.conflict();
    if (!PHOTO_EDITABLE.has(p.status))
      throw Problem.conflict('The photo can only be changed while the post is a draft.');
    await this.prisma.db.$transaction(async (tx) => {
      const bumped = await tx.socialPost.updateMany({
        where: { id, version },
        data: { version: { increment: 1 }, withImage: false },
      });
      if (!bumped.count) throw Problem.conflict();
      await tx.socialPostTarget.updateMany({
        where: { postId: id },
        data: { imageKey: null, width: null, height: null },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        action: 'social_post.photo_removed',
        entityType: 'social_post',
        entityId: id,
      });
    });
    return this.get(actor, id);
  }

  /** A target's image for staff who see posts. */
  async image(actor: StaffActor, targetId: string, res: Response): Promise<void> {
    this.reader(actor);
    const t = await this.prisma.db.socialPostTarget.findFirst({
      where: { id: targetId, organizationId: actor.organizationId },
    });
    if (!t?.imageKey) throw Problem.notFound();
    const obj = await this.media.storage().get(t.imageKey);
    sendStoredFile(res, {
      body: obj.body,
      fileName: `${t.platform}.jpg`,
      mimeType: 'image/jpeg',
      contentLength: obj.contentLength,
    });
  }

  /**
   * The image under its short-lived random name, without sign-in: Instagram fetches post images
   * from a public address. The name exists only while the post is being published.
   */
  async publicImage(token: string, res: Response, video = false, extra = 0): Promise<void> {
    const t = await this.prisma.db.socialPostTarget.findUnique({ where: { publicToken: token } });
    // Instagram Reels fetch the library video the same way (ADR 0051); carousel photos after the
    // first by their number (ADR 0062).
    const key = video ? t?.videoKey : extra ? (t?.extraImageKeys[extra - 1] ?? null) : t?.imageKey;
    if (!key) throw Problem.notFound();
    const obj = await this.media.storage().get(key);
    res.status(200);
    res.setHeader('Content-Type', video ? 'video/mp4' : 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (obj.contentLength !== undefined) res.setHeader('Content-Length', String(obj.contentLength));
    obj.body.on('error', () => res.destroy());
    obj.body.pipe(res);
  }

  // ───────────── Plans ─────────────

  private planView(p: Prisma.SocialPlanGetPayload<object>): SocialPlanView {
    return {
      id: p.id,
      name: p.name,
      enabled: p.enabled,
      weekdays: p.weekdays,
      timeOfDay: p.timeOfDay,
      timeZone: p.timeZone,
      accountIds: p.accountIds,
      topics: p.topics,
      nextTopic: p.nextTopic,
      withImage: p.withImage,
      nextSlotAt: p.enabled
        ? (nextPlanSlot(
            p,
            p.lastSlotAt && p.lastSlotAt > new Date() ? p.lastSlotAt : new Date(),
          )?.toISOString() ?? null)
        : null,
    };
  }

  async plans(actor: StaffActor): Promise<SocialPlanView[]> {
    this.reader(actor);
    const rows = await this.prisma.db.socialPlan.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => this.planView(r));
  }

  async savePlan(
    actor: StaffActor,
    id: string | null,
    input: z.output<typeof socialPlanInputSchema>,
  ): Promise<SocialPlanView> {
    if (!this.canCreate(actor)) throw Problem.forbidden();
    const org = actor.organizationId;
    await this.buffer.assertMayPublish(actor, input.accountIds);
    const accounts = await publishableAccounts(this.prisma.db, org, input.accountIds);
    if (accounts.length !== new Set(input.accountIds).size)
      throw Problem.validation([
        { path: 'accountIds', message: 'Choose connected accounts that can publish posts.' },
      ]);
    if (id) {
      const existing = await this.prisma.db.socialPlan.findFirst({
        where: { id, organizationId: org, deletedAt: null },
      });
      if (!existing) throw Problem.notFound();
    }
    const row = await this.prisma.db.$transaction(async (tx) => {
      const data = {
        name: input.name,
        enabled: input.enabled,
        weekdays: input.weekdays,
        timeOfDay: input.timeOfDay,
        timeZone: input.timeZone,
        accountIds: input.accountIds,
        topics: input.topics,
        withImage: input.withImage,
      };
      const r = id
        ? await tx.socialPlan.update({ where: { id }, data })
        : await tx.socialPlan.create({
            data: { ...data, organizationId: org, createdBy: actor.userId },
          });
      await this.audit.recordIn(tx, {
        organizationId: org,
        actorId: actor.userId,
        action: id ? 'social_plan.updated' : 'social_plan.created',
        entityType: 'social_plan',
        entityId: r.id,
        metadata: { enabled: r.enabled, weekdays: r.weekdays, timeOfDay: r.timeOfDay },
      });
      return r;
    });
    return this.planView(row);
  }

  async deletePlan(actor: StaffActor, id: string): Promise<void> {
    if (!this.canCreate(actor)) throw Problem.forbidden();
    const p = await this.prisma.db.socialPlan.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!p) throw Problem.notFound();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialPlan.update({
        where: { id },
        data: { deletedAt: new Date(), enabled: false },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: 'social_plan.deleted',
        entityType: 'social_plan',
        entityId: id,
      });
    });
  }

  /** Drafts waiting for the actor's approval, for the menu badge. */
  async waiting(actor: StaffActor): Promise<{ posts: number }> {
    if (!this.canApprove(actor)) return { posts: 0 };
    const posts = await this.prisma.db.socialPost.count({
      where: { organizationId: actor.organizationId, status: 'awaiting_approval' },
    });
    return { posts };
  }
}
