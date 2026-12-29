import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@flydesk/db';
import {
  complianceBlock,
  distribute,
  existingGroupTimes,
  openHolds,
  firstRun,
  loadProtectionSettings,
  loadPublishingSettings,
  paceGroups,
  paceScope,
  planRun,
  prepareGroups,
  libraryPhoto,
  aiView,
  AiQuotaError,
  loadAiSettings,
  writeLibraryPost,
  writeAiPost,
  drawImage,
  channelBoards,
  ensureCutSizes,
  generationSize,
  usageRecorder,
  resolveDestinations,
  SocialApiError,
  findDuplicates,
  findSlot,
  freeSlotFor,
  type RunPlan,
  signInStatus,
} from '@flydesk/social';
import {
  type calendarMoveSchema,
  type GroupOptions,
  type GroupRunPreview,
  groupUrlKey,
  isGroupKind,
  LIBRARY_IMAGE_MAX_BYTES,
  LIBRARY_MAX_FILES,
  LIBRARY_VIDEO_MAX_BYTES,
  type ManualDestinationKind,
  type manualDestinationInputSchema,
  BUFFER_SERVICES,
  bufferProviderOptionsSchema,
  type ManualDestinationView,
  type manualTaskPatchSchema,
  type manualTaskRescheduleSchema,
  type ManualTaskStatus,
  type ManualTaskView,
  nextOccurrence,
  occurrencesBetween,
  type publishingGroupInputSchema,
  type PublishingGroupView,
  recurrenceSchema,
  type RecurrenceRule,
  scopeFilter,
  shortestGapMinutes,
  type SocialCalendarEvent,
  type socialCalendarQuerySchema,
  type socialContentInputSchema,
  type socialContentPatchSchema,
  type socialContentQuerySchema,
  type SocialContentStatus,
  type SocialContentView,
  type socialAiWriteSchema,
  type SocialAiWriteView,
  type SocialDashboardView,
  type SocialHistoryRow,
  type socialHistoryQuerySchema,
  type SocialLibraryOptions,
  type SocialMediaFileView,
  SOCIAL_PLATFORM_INFO,
  SOCIAL_PUBLISHING_SETTINGS_KEY,
  type socialPublishingSettingsSchema,
  type ScheduleKind,
  type ScheduleStatus,
  type socialScheduleInputSchema,
  type socialSchedulePatchSchema,
  type SocialScheduleView,
  RESULT_STATUSES,
  type ResultStatus,
  type socialAiPostSchema,
  type SocialAiPostView,
  type socialResultsQuerySchema,
  type SocialResultRow,
  CONTENT_POST_TYPES,
  type ContentPostType,
  parseImageSize,
  formatSpec,
  type FormatTarget,
  PLATFORM_FORMATS,
  POST_TYPES,
  type PostType,
  type SocialDuplicate,
  type SocialSchedulePreview,
  type SocialSignInWarning,
  xWeightedLength,
} from '@flydesk/shared';

/** The picture shape a format wants: tall for Reels, Stories, Shorts and Pins, else 4:5. */
function aiShape(type: ContentPostType): { width: number; height: number } {
  if (type === 'reel' || type === 'story' || type === 'short') return { width: 1080, height: 1920 };
  if (type === 'pin') return { width: 1000, height: 1500 };
  if (type === 'multi_photo') return { width: 1080, height: 1080 };
  return { width: 1080, height: 1350 };
}
import type { Response } from 'express';
import { uuidv7 } from 'uuidv7';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { sendStoredFile } from '../common/send-file.js';
import { MediaService } from '../media/media.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hiddenUserIds, MANAGEMENT } from '../users/founder-privacy.js';
import { SocialDepsService } from './social-deps.service.js';
import { SocialBufferService } from './social-buffer.service.js';
import { SocialGroupsService } from './social-groups.service.js';

export interface UploadedLibraryFile {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

const contentInclude = { media: { orderBy: { position: 'asc' } } } as const;
type ContentRow = Prisma.SocialContentGetPayload<{ include: typeof contentInclude }>;
type ScheduleRow = Prisma.SocialScheduleGetPayload<{
  include: { content: { select: { title: true } } };
}>;

/** After the last file, also when earlier files were removed and left a gap. */
function nextPosition(media: { position: number }[]): number {
  return media.reduce((max, m) => Math.max(max, m.position + 1), 0);
}

/** JPEG, PNG or WebP by the first bytes: the browser's type and the name can be missing or wrong. */
function isPhoto(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  return (
    head.startsWith('\xff\xd8\xff') ||
    head.startsWith('\x89PNG') ||
    (head.startsWith('RIFF') && head.endsWith('WEBP'))
  );
}

/** MP4 files start with a box whose type is `ftyp` (ISO/IEC 14496-12). */
function isMp4(bytes: Uint8Array): boolean {
  return (
    bytes.length > 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  );
}

const cleanName = (n: string) =>
  Buffer.from(n, 'latin1')
    .toString('utf8')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\p{Cc}/gu, '_')
    .slice(0, 200) || 'file';

/**
 * The social media library (ADR 0051): content, files, destinations, publishing groups,
 * schedules, the calendar, history, manual tasks and the dashboard. `social_post.create` makes and
 * schedules content; `social_post.approve` approves schedules (and publishes without waiting);
 * `social_account.manage` keeps destinations, groups and the posting rules.
 */
@Injectable()
export class SocialLibraryService {
  private readonly logger = new Logger('SocialLibrary');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
    private readonly social: SocialDepsService,
    private readonly groups: SocialGroupsService,
    private readonly buffer: SocialBufferService,
  ) {}

  private canCreate(a: StaffActor) {
    return Boolean(scopeFilter(a, 'social_post.create'));
  }
  private canApprove(a: StaffActor) {
    return Boolean(scopeFilter(a, 'social_post.approve'));
  }
  private canManage(a: StaffActor) {
    return Boolean(scopeFilter(a, 'social_account.manage'));
  }
  private reader(a: StaffActor) {
    if (!this.canCreate(a) && !this.canApprove(a) && !this.canManage(a)) throw Problem.forbidden();
  }
  private writer(a: StaffActor) {
    if (!this.canCreate(a)) throw Problem.forbidden();
  }
  private manager(a: StaffActor) {
    if (!this.canManage(a)) throw Problem.forbidden();
  }

  /**
   * The business's text AI writes (or improves) a library post: title, caption and hashtags
   * (ADR 0056). Nothing is saved: the editor fills its fields and the person saves.
   */
  async aiWrite(
    actor: StaffActor,
    body: z.output<typeof socialAiWriteSchema>,
  ): Promise<SocialAiWriteView> {
    this.writer(actor);
    const deps = this.social.deps;
    const settings = await loadAiSettings(deps.prisma, actor.organizationId);
    if (!aiView(settings).ready.text)
      throw Problem.notConfigured(
        'No text AI is set up. An admin chooses one in Settings → Social media → AI.',
      );
    let out: SocialAiWriteView;
    try {
      out = await writeLibraryPost(
        fetch,
        deps.keyring,
        settings,
        body.brief,
        body.caption ? { caption: body.caption, hashtags: body.hashtags } : null,
        usageRecorder(deps.prisma, actor.organizationId, 'ai_write', actor.userId),
      );
    } catch (e) {
      if (e instanceof AiQuotaError || e instanceof SocialApiError)
        throw Problem.validation([{ path: 'brief', message: e.message }]);
      throw e;
    }
    await this.audit.record({
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: 'social_content.ai_written',
      entityType: 'social_content',
      entityId: null,
      metadata: { provider: settings.textProvider, improved: Boolean(body.caption) },
    });
    return out;
  }

  private async names(actor: StaffActor, ids: (string | null)[]): Promise<Map<string, string>> {
    const want = [...new Set(ids.filter((x): x is string => Boolean(x)))];
    if (!want.length) return new Map();
    const [users, hidden] = await Promise.all([
      this.prisma.db.user.findMany({
        where: { id: { in: want } },
        select: { id: true, displayName: true },
      }),
      hiddenUserIds(this.prisma, actor),
    ]);
    return new Map(users.map((u) => [u.id, hidden.includes(u.id) ? MANAGEMENT : u.displayName]));
  }

  private audited(
    tx: Prisma.TransactionClient,
    actor: StaffActor,
    action: string,
    entityType: string,
    entityId: string,
    metadata?: Record<string, unknown>,
  ) {
    return this.audit.recordIn(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      action,
      entityType,
      entityId,
      ...(metadata ? { metadata: metadata as Prisma.InputJsonObject } : {}),
    });
  }

  // ───────────── Options and settings ─────────────

  async options(actor: StaffActor): Promise<SocialLibraryOptions> {
    this.reader(actor);
    const org = actor.organizationId;
    const [accounts, destinations, groups, departments, facets, settings] = await Promise.all([
      this.prisma.db.socialAccount.findMany({
        where: { organizationId: org },
        select: { id: true, name: true, platform: true, enabled: true, publishVia: true },
        orderBy: { name: 'asc' },
      }),
      // Facebook and LinkedIn groups live in the group library (ADR 0054), not in this list.
      this.prisma.db.socialDestination.findMany({
        where: {
          organizationId: org,
          deletedAt: null,
          kind: { notIn: ['facebook_group', 'linkedin_group'] },
        },
        orderBy: { name: 'asc' },
      }),
      this.prisma.db.socialPublishingGroup.findMany({
        where: { organizationId: org, deletedAt: null },
        orderBy: { name: 'asc' },
      }),
      this.prisma.db.department.findMany({
        where: { organizationId: org },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.db.socialContent.findMany({
        where: { organizationId: org, deletedAt: null },
        select: { brand: true, category: true, campaign: true },
        distinct: ['brand', 'category', 'campaign'],
        take: 1000,
      }),
      loadPublishingSettings(this.prisma.db, org),
    ]);
    const [protection, groupCounts] = await Promise.all([
      loadProtectionSettings(this.prisma.db, org),
      this.prisma.db.socialDestination.groupBy({
        by: ['kind'],
        where: {
          organizationId: org,
          deletedAt: null,
          enabled: true,
          blacklisted: false,
          kind: { in: ['facebook_group', 'linkedin_group'] },
        },
        _count: { _all: true },
      }),
    ]);
    const groupCount = { facebook_group: 0, linkedin_group: 0 };
    for (const g of groupCounts)
      if (g.kind === 'facebook_group' || g.kind === 'linkedin_group')
        groupCount[g.kind] = g._count._all;
    const uniq = (xs: (string | null)[]) =>
      [...new Set(xs.filter((x): x is string => Boolean(x)))].sort((a, b) => a.localeCompare(b));
    const pins = await this.prisma.db.socialBufferChannel.findMany({
      where: { organizationId: org, authorized: true, service: BUFFER_SERVICES.pinterest },
      select: { accountId: true, boards: true, defaultBoardId: true },
    });
    const pinOf = new Map(pins.map((p) => [p.accountId, p]));
    return {
      accounts: accounts.map((a) => ({
        id: a.id,
        name: a.name,
        platform: a.platform,
        boards: channelBoards(pinOf.get(a.id)?.boards),
        defaultBoardId: pinOf.get(a.id)?.defaultBoardId ?? null,
        // YouTube publishes videos only (ADR 0068); the Create Post screen checks the format.
        publish:
          a.enabled &&
          (SOCIAL_PLATFORM_INFO[a.platform].publish ||
            Boolean(SOCIAL_PLATFORM_INFO[a.platform].publishVideo)),
        via: a.publishVia === 'buffer' ? ('buffer' as const) : ('direct' as const),
      })),
      destinations: destinations.map((d) => this.destinationView(d)),
      groups: groups.map((g) => this.groupView(g)),
      departments,
      brands: uniq([...facets.map((f) => f.brand), ...destinations.map((d) => d.brand)]),
      categories: uniq(facets.map((f) => f.category)),
      campaigns: uniq(facets.map((f) => f.campaign)),
      settings,
      protection,
      groupCount,
      can: {
        create: this.canCreate(actor),
        approve: this.canApprove(actor),
        manage: this.canManage(actor),
      },
    };
  }

  async saveSettings(
    actor: StaffActor,
    body: z.output<typeof socialPublishingSettingsSchema>,
  ): Promise<void> {
    this.manager(actor);
    const before = await loadPublishingSettings(this.prisma.db, actor.organizationId);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.appSetting.upsert({
        where: {
          organizationId_key: {
            organizationId: actor.organizationId,
            key: SOCIAL_PUBLISHING_SETTINGS_KEY,
          },
        },
        create: {
          organizationId: actor.organizationId,
          key: SOCIAL_PUBLISHING_SETTINGS_KEY,
          value: body,
          updatedBy: actor.userId,
        },
        update: { value: body, updatedBy: actor.userId },
      });
      await this.audited(
        tx,
        actor,
        'social_publishing.settings_changed',
        'app_setting',
        actor.organizationId,
        {
          before,
          after: body,
        },
      );
    });
  }

  // ───────────── Destinations ─────────────

  private destinationView(d: Prisma.SocialDestinationGetPayload<object>): ManualDestinationView {
    return {
      id: d.id,
      kind: d.kind as ManualDestinationKind,
      name: d.name,
      url: d.url,
      brand: d.brand,
      notes: d.notes,
      enabled: d.enabled,
      createdAt: d.createdAt.toISOString(),
    };
  }

  /** A Facebook or LinkedIn group is kept once per business (ADR 0054): its address key. */
  private async groupKey(
    actor: StaffActor,
    body: z.output<typeof manualDestinationInputSchema>,
    exceptId?: string,
  ): Promise<string | null> {
    if (!isGroupKind(body.kind)) return null;
    const k = groupUrlKey(body.url);
    if (!k || k.kind !== body.kind)
      throw Problem.validation([
        {
          path: 'url',
          message: 'Paste the group’s address, e.g. https://www.facebook.com/groups/…',
        },
      ]);
    const dup = await this.prisma.db.socialDestination.findFirst({
      where: {
        organizationId: actor.organizationId,
        urlKey: k.key,
        deletedAt: null,
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
    });
    if (dup) throw Problem.conflict(`This group is already in the library as "${dup.name}".`);
    return k.key;
  }

  async createDestination(
    actor: StaffActor,
    body: z.output<typeof manualDestinationInputSchema>,
  ): Promise<ManualDestinationView> {
    this.manager(actor);
    const urlKey = await this.groupKey(actor, body);
    const row = await this.prisma.db.$transaction(async (tx) => {
      const d = await tx.socialDestination.create({
        data: { ...body, urlKey, organizationId: actor.organizationId, createdBy: actor.userId },
      });
      await this.audited(tx, actor, 'social_destination.created', 'social_destination', d.id, {
        kind: d.kind,
        name: d.name,
      });
      return d;
    });
    return this.destinationView(row);
  }

  async updateDestination(
    actor: StaffActor,
    id: string,
    body: z.output<typeof manualDestinationInputSchema>,
  ): Promise<ManualDestinationView> {
    this.manager(actor);
    const before = await this.prisma.db.socialDestination.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!before) throw Problem.notFound();
    const urlKey = await this.groupKey(actor, body, id);
    const row = await this.prisma.db.$transaction(async (tx) => {
      const d = await tx.socialDestination.update({ where: { id }, data: { ...body, urlKey } });
      await this.audited(tx, actor, 'social_destination.updated', 'social_destination', id, {
        before: { name: before.name, url: before.url, enabled: before.enabled },
        after: { name: d.name, url: d.url, enabled: d.enabled },
      });
      return d;
    });
    return this.destinationView(row);
  }

  async deleteDestination(actor: StaffActor, id: string): Promise<void> {
    this.manager(actor);
    const d = await this.prisma.db.socialDestination.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!d) throw Problem.notFound();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialDestination.update({
        where: { id },
        data: { deletedAt: new Date(), urlKey: null },
      });
      await this.audited(tx, actor, 'social_destination.deleted', 'social_destination', id, {
        name: d.name,
      });
    });
  }

  // ───────────── Publishing groups ─────────────

  private groupView(g: Prisma.SocialPublishingGroupGetPayload<object>): PublishingGroupView {
    return {
      id: g.id,
      name: g.name,
      description: g.description,
      accountIds: g.accountIds,
      destinationIds: g.destinationIds,
      createdAt: g.createdAt.toISOString(),
    };
  }

  private async checkTargets(
    actor: StaffActor,
    accountIds: string[],
    destinationIds: string[],
    groupIds: string[] = [],
  ): Promise<void> {
    const org = actor.organizationId;
    // X channels through Buffer can be kept to the people assigned to them (ADR 0070).
    await this.buffer.assertMayPublish(actor, accountIds);
    const [a, d, g] = await Promise.all([
      this.prisma.db.socialAccount.count({
        where: { id: { in: accountIds }, organizationId: org },
      }),
      this.prisma.db.socialDestination.count({
        where: { id: { in: destinationIds }, organizationId: org, deletedAt: null },
      }),
      this.prisma.db.socialPublishingGroup.count({
        where: { id: { in: groupIds }, organizationId: org, deletedAt: null },
      }),
    ]);
    if (
      a !== new Set(accountIds).size ||
      d !== new Set(destinationIds).size ||
      g !== new Set(groupIds).size
    )
      throw Problem.validation([
        {
          path: 'accountIds',
          message: 'One of the chosen accounts, destinations or groups is gone.',
        },
      ]);
  }

  async createGroup(
    actor: StaffActor,
    body: z.output<typeof publishingGroupInputSchema>,
  ): Promise<PublishingGroupView> {
    this.manager(actor);
    await this.checkTargets(actor, body.accountIds, body.destinationIds);
    const row = await this.prisma.db.$transaction(async (tx) => {
      const g = await tx.socialPublishingGroup.create({
        data: { ...body, organizationId: actor.organizationId, createdBy: actor.userId },
      });
      await this.audited(tx, actor, 'social_group.created', 'social_publishing_group', g.id, {
        name: g.name,
        accounts: g.accountIds.length,
        destinations: g.destinationIds.length,
      });
      return g;
    });
    return this.groupView(row);
  }

  async updateGroup(
    actor: StaffActor,
    id: string,
    body: z.output<typeof publishingGroupInputSchema>,
  ): Promise<PublishingGroupView> {
    this.manager(actor);
    const before = await this.prisma.db.socialPublishingGroup.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!before) throw Problem.notFound();
    await this.checkTargets(actor, body.accountIds, body.destinationIds);
    const row = await this.prisma.db.$transaction(async (tx) => {
      const g = await tx.socialPublishingGroup.update({ where: { id }, data: body });
      await this.audited(tx, actor, 'social_group.updated', 'social_publishing_group', id, {
        before: {
          name: before.name,
          accountIds: before.accountIds,
          destinationIds: before.destinationIds,
        },
        after: { name: g.name, accountIds: g.accountIds, destinationIds: g.destinationIds },
      });
      return g;
    });
    return this.groupView(row);
  }

  async deleteGroup(actor: StaffActor, id: string): Promise<void> {
    this.manager(actor);
    const g = await this.prisma.db.socialPublishingGroup.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!g) throw Problem.notFound();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialPublishingGroup.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.audited(tx, actor, 'social_group.deleted', 'social_publishing_group', id, {
        name: g.name,
      });
    });
  }

  // ───────────── Content ─────────────

  private fileView(f: Prisma.SocialMediaFileGetPayload<object>): SocialMediaFileView {
    return {
      id: f.id,
      kind: f.kind === 'video' ? 'video' : 'image',
      name: f.name,
      mimeType: f.mimeType,
      size: f.size,
      width: f.width,
      height: f.height,
      position: f.position,
      platforms: f.platforms,
    };
  }

  private async contentViews(actor: StaffActor, rows: ContentRow[]): Promise<SocialContentView[]> {
    const names = await this.names(
      actor,
      rows.map((r) => r.createdBy),
    );
    const deptIds = [
      ...new Set(rows.map((r) => r.departmentId).filter((x): x is string => Boolean(x))),
    ];
    const depts = deptIds.length
      ? await this.prisma.db.department.findMany({
          where: { id: { in: deptIds } },
          select: { id: true, name: true },
        })
      : [];
    const dn = new Map(depts.map((d) => [d.id, d.name]));
    return rows.map((c) => ({
      id: c.id,
      title: c.title,
      caption: c.caption,
      hashtags: c.hashtags,
      linkUrl: c.linkUrl,
      whatsappUrl: c.whatsappUrl,
      brand: c.brand,
      departmentId: c.departmentId,
      departmentName: c.departmentId ? (dn.get(c.departmentId) ?? null) : null,
      category: c.category,
      campaign: c.campaign,
      isTemplate: c.isTemplate,
      status: c.status as SocialContentStatus,
      targetCountries: c.targetCountries,
      languages: c.languages,
      audience: c.audience,
      products: c.products,
      objective: c.objective,
      keywords: c.keywords,
      postType: (CONTENT_POST_TYPES as readonly string[]).includes(c.postType)
        ? (c.postType as ContentPostType)
        : 'auto',
      aiImageSize: c.aiImageSize,
      media: c.media.map((m) => this.fileView(m)),
      publishCount: c.publishCount,
      lastPublishedAt: c.lastPublishedAt?.toISOString() ?? null,
      createdBy: c.createdBy ? (names.get(c.createdBy) ?? null) : null,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
      version: c.version,
    }));
  }

  private async content(actor: StaffActor, id: string): Promise<ContentRow> {
    const c = await this.prisma.db.socialContent.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
      include: contentInclude,
    });
    if (!c) throw Problem.notFound();
    return c;
  }

  async listContents(
    actor: StaffActor,
    q: z.output<typeof socialContentQuerySchema>,
  ): Promise<SocialContentView[]> {
    this.reader(actor);
    const rows = await this.prisma.db.socialContent.findMany({
      where: {
        organizationId: actor.organizationId,
        deletedAt: null,
        ...(q.status === 'all' ? { status: { not: 'archived' } } : { status: q.status }),
        ...(q.brand ? { brand: q.brand } : {}),
        ...(q.category ? { category: q.category } : {}),
        ...(q.campaign ? { campaign: q.campaign } : {}),
        ...(q.departmentId ? { departmentId: q.departmentId } : {}),
        ...(q.templates === 'only'
          ? { isTemplate: true }
          : q.templates === 'exclude'
            ? { isTemplate: false }
            : {}),
        ...(q.q
          ? {
              OR: [
                { title: { contains: q.q, mode: 'insensitive' } },
                { caption: { contains: q.q, mode: 'insensitive' } },
                { hashtags: { contains: q.q, mode: 'insensitive' } },
                { campaign: { contains: q.q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      include: contentInclude,
      orderBy: { updatedAt: 'desc' },
      take: 300,
    });
    return this.contentViews(actor, rows);
  }

  async getContent(actor: StaffActor, id: string): Promise<SocialContentView> {
    this.reader(actor);
    const [v] = await this.contentViews(actor, [await this.content(actor, id)]);
    if (!v) throw Problem.notFound();
    return v;
  }

  private async checkDepartment(actor: StaffActor, id: string | null | undefined) {
    if (!id) return;
    const d = await this.prisma.db.department.count({
      where: { id, organizationId: actor.organizationId },
    });
    if (!d) throw Problem.validation([{ path: 'departmentId', message: 'Choose a department.' }]);
  }

  async createContent(
    actor: StaffActor,
    body: z.output<typeof socialContentInputSchema>,
  ): Promise<SocialContentView> {
    this.writer(actor);
    await this.checkDepartment(actor, body.departmentId);
    const id = await this.prisma.db.$transaction(async (tx) => {
      const c = await tx.socialContent.create({
        data: { ...body, organizationId: actor.organizationId, createdBy: actor.userId },
      });
      await this.audited(tx, actor, 'social_content.created', 'social_content', c.id, {
        title: c.title,
      });
      return c.id;
    });
    return this.getContent(actor, id);
  }

  async updateContent(
    actor: StaffActor,
    id: string,
    body: z.output<typeof socialContentPatchSchema>,
  ): Promise<SocialContentView> {
    this.writer(actor);
    const c = await this.content(actor, id);
    if (c.version !== body.version) throw Problem.conflict();
    await this.checkDepartment(actor, body.departmentId);
    const { version, mediaOrder, ...fields } = body;
    await this.prisma.db.$transaction(async (tx) => {
      const bumped = await tx.socialContent.updateMany({
        where: { id, version },
        data: { ...fields, version: { increment: 1 } },
      });
      if (!bumped.count) throw Problem.conflict();
      if (mediaOrder) {
        const order = [
          ...mediaOrder,
          ...c.media.map((m) => m.id).filter((x) => !mediaOrder.includes(x)),
        ];
        for (const [i, fid] of order.entries())
          await tx.socialMediaFile.updateMany({
            where: { id: fid, contentId: id },
            data: { position: i },
          });
      }
      await this.audited(tx, actor, 'social_content.updated', 'social_content', id, {
        fields: Object.keys(fields),
        ...(fields.status ? { status: { from: c.status, to: fields.status } } : {}),
      });
    });
    return this.getContent(actor, id);
  }

  /** A copy with the same files (stored once; the copy points at the same objects). */
  async duplicateContent(actor: StaffActor, id: string): Promise<SocialContentView> {
    this.writer(actor);
    const c = await this.content(actor, id);
    const copyId = await this.prisma.db.$transaction(async (tx) => {
      const copy = await tx.socialContent.create({
        data: {
          organizationId: actor.organizationId,
          title: `${c.title} (copy)`.slice(0, 200),
          caption: c.caption,
          hashtags: c.hashtags,
          linkUrl: c.linkUrl,
          whatsappUrl: c.whatsappUrl,
          brand: c.brand,
          departmentId: c.departmentId,
          category: c.category,
          campaign: c.campaign,
          targetCountries: c.targetCountries,
          languages: c.languages,
          audience: c.audience,
          products: c.products,
          objective: c.objective,
          keywords: c.keywords,
          postType: c.postType,
          aiImageSize: c.aiImageSize,
          isTemplate: false,
          status: 'draft',
          createdBy: actor.userId,
          media: {
            create: c.media.map((m) => ({
              organizationId: actor.organizationId,
              kind: m.kind,
              name: m.name,
              mimeType: m.mimeType,
              size: m.size,
              sha256: m.sha256,
              storageKey: m.storageKey,
              width: m.width,
              height: m.height,
              position: m.position,
              cuts: m.cuts as Prisma.InputJsonValue,
              createdBy: actor.userId,
            })),
          },
        },
      });
      await this.audited(tx, actor, 'social_content.duplicated', 'social_content', copy.id, {
        from: id,
      });
      return copy.id;
    });
    return this.getContent(actor, copyId);
  }

  /** Deleting keeps history: content with posts is archived; content never used is removed. */
  async deleteContent(actor: StaffActor, id: string): Promise<void> {
    this.writer(actor);
    const c = await this.content(actor, id);
    const active = await this.prisma.db.socialSchedule.count({
      where: { contentId: id, status: { in: ['active', 'paused', 'awaiting_approval'] } },
    });
    if (active) throw Problem.conflict('Cancel this content’s schedules before deleting it.');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialContent.update({
        where: { id },
        data: { deletedAt: new Date(), status: 'archived', version: { increment: 1 } },
      });
      await this.audited(tx, actor, 'social_content.deleted', 'social_content', id, {
        title: c.title,
      });
    });
  }

  /**
   * Adds a photo or video to a library item, or replaces one of its files in place (`replace`).
   * Photos are checked by their content, turned upright and stored as JPEG (ADR 0057); videos must
   * be MP4. Every file is virus-scanned. Each failure says what to do: a wrong type or size, the
   * scanner or file storage being down; nothing ends as an unexplained server error.
   */
  async uploadMedia(
    actor: StaffActor,
    id: string,
    file: UploadedLibraryFile,
    replace: string | null = null,
    platforms: string[] = [],
  ): Promise<SocialContentView> {
    this.writer(actor);
    const c = await this.content(actor, id);
    const old = replace ? c.media.find((m) => m.id === replace) : null;
    if (replace && !old) throw Problem.notFound('That file is no longer on this post.');
    if (!old && c.media.length >= LIBRARY_MAX_FILES)
      throw Problem.validation([
        { path: 'file', message: `A post can have up to ${String(LIBRARY_MAX_FILES)} files.` },
      ]);
    const store = this.media.storage();
    // A view of multer's buffer, not a copy: videos can be 200 MB.
    const bytes = new Uint8Array(
      file.buffer.buffer,
      file.buffer.byteOffset,
      file.buffer.byteLength,
    );
    // MP4 and iPhone MOV files start with an `ftyp` box; other videos (WebM…) are told by type.
    // HEIC and AVIF photos use the same box, with their own brands.
    const brand = isMp4(bytes) ? Buffer.from(bytes.subarray(8, 12)).toString('latin1') : '';
    const avif = /^(avif|avis)$/.test(brand);
    const heic = /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand);
    const photoBytes = isPhoto(bytes) || heic || avif;
    const video = !photoBytes && (isMp4(bytes) || file.mimetype.startsWith('video/'));
    if (video && bytes.byteLength > LIBRARY_VIDEO_MAX_BYTES)
      throw Problem.validation([{ path: 'file', message: 'Videos can be up to 200 MB.' }]);
    if (!video && bytes.byteLength > LIBRARY_IMAGE_MAX_BYTES)
      throw Problem.validation([{ path: 'file', message: 'Photos can be up to 15 MB.' }]);
    await this.media.scan(bytes);
    const kind: 'image' | 'video' = video ? 'video' : 'image';
    const mimeType = video ? 'video/mp4' : 'image/jpeg';
    let stored: Uint8Array = bytes;
    let width: number | null = null;
    let height: number | null = null;
    if (video) {
      // Phone videos (MOV, HEVC) become H.264 MP4, which every platform takes (ADR 0061).
      const web = await this.media.webVideo(bytes);
      if (!web && !isMp4(bytes))
        throw Problem.validation([
          {
            path: 'file',
            message: 'Videos must be MP4 files (H.264). Convert the video and try again.',
          },
        ]);
      if (web) stored = web.bytes;
      if (stored.byteLength > LIBRARY_VIDEO_MAX_BYTES)
        throw Problem.validation([
          { path: 'file', message: 'The converted video is over 200 MB. Upload a shorter video.' },
        ]);
    } else {
      let src = bytes;
      try {
        let photo;
        try {
          photo = await libraryPhoto(src);
        } catch (first) {
          // iPhone HEIC photos: read through ffmpeg when the image library cannot (ADR 0061).
          const jpeg = heic ? await this.media.photoToJpeg(bytes) : null;
          if (!jpeg) throw first;
          src = jpeg;
          photo = await libraryPhoto(src);
        }
        stored = photo.bytes;
        width = photo.width;
        height = photo.height;
      } catch (e) {
        throw Problem.validation([
          {
            path: 'file',
            message: heic
              ? 'This iPhone photo (HEIC) could not be read. Export it as JPEG, or set the iPhone camera to "Most Compatible", and upload again.'
              : e instanceof SocialApiError
                ? e.message
                : 'Choose a JPEG, PNG or WebP photo, or a video.',
          },
        ]);
      }
    }
    const fileId = uuidv7();
    const storageKey = `social/${actor.organizationId}/library/${fileId}${video ? '.mp4' : '.jpg'}`;
    try {
      await store.put(storageKey, stored, mimeType);
    } catch (e) {
      this.logger.error({ msg: 'library upload: storage refused the file', storageKey, err: e });
      throw Problem.notConfigured(
        'File storage did not accept the file. Try again in a minute; if it keeps failing, an administrator should check the storage service.',
      );
    }
    await this.prisma.db.$transaction(async (tx) => {
      if (old) await tx.socialMediaFile.deleteMany({ where: { id: old.id, contentId: id } });
      await tx.socialMediaFile.create({
        data: {
          id: fileId,
          organizationId: actor.organizationId,
          contentId: id,
          kind,
          name: cleanName(file.originalname),
          mimeType,
          size: stored.byteLength,
          sha256: createHash('sha256').update(stored).digest('hex'),
          storageKey,
          width,
          height,
          position: old ? old.position : nextPosition(c.media),
          platforms: old && !platforms.length ? old.platforms : platforms,
          createdBy: actor.userId,
        },
      });
      await tx.socialContent.update({ where: { id }, data: { version: { increment: 1 } } });
      await this.audited(
        tx,
        actor,
        old ? 'social_content.file_replaced' : 'social_content.file_added',
        'social_content',
        id,
        { fileId, kind, bytes: stored.byteLength, ...(old ? { replaced: old.id } : {}) },
      );
    });
    return this.getContent(actor, id);
  }

  async removeMedia(actor: StaffActor, id: string, fileId: string): Promise<SocialContentView> {
    this.writer(actor);
    await this.content(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.socialMediaFile.deleteMany({ where: { id: fileId, contentId: id } });
      if (!r.count) throw Problem.notFound();
      await tx.socialContent.update({ where: { id }, data: { version: { increment: 1 } } });
      await this.audited(tx, actor, 'social_content.file_removed', 'social_content', id, {
        fileId,
      });
    });
    return this.getContent(actor, id);
  }

  async mediaFile(
    actor: StaffActor,
    fileId: string,
    res: Response,
    download: boolean,
  ): Promise<void> {
    this.reader(actor);
    const f = await this.prisma.db.socialMediaFile.findFirst({
      where: { id: fileId, organizationId: actor.organizationId },
    });
    if (!f) throw Problem.notFound();
    const obj = await this.media.storage().get(f.storageKey);
    sendStoredFile(
      res,
      {
        body: obj.body,
        fileName: f.name,
        mimeType: f.mimeType,
        contentLength: obj.contentLength,
      },
      { download },
    );
  }

  // ───────────── Schedules ─────────────

  private async scheduleViews(
    actor: StaffActor,
    rows: ScheduleRow[],
  ): Promise<SocialScheduleView[]> {
    const names = await this.names(
      actor,
      rows.flatMap((r) => [r.createdBy, r.approvedBy]),
    );
    const rotationIds = [...new Set(rows.flatMap((r) => r.rotationContentIds))];
    const titles = new Map(
      rotationIds.length
        ? (
            await this.prisma.db.socialContent.findMany({
              where: { organizationId: actor.organizationId, id: { in: rotationIds } },
              select: { id: true, title: true },
            })
          ).map((c) => [c.id, c.title])
        : [],
    );
    const now = new Date();
    return rows.map((s) => {
      const rule = s.recurrence ? recurrenceSchema.safeParse(s.recurrence) : null;
      const upcoming =
        s.status === 'active' && s.kind === 'recurring' && rule?.success
          ? occurrencesBetween(
              rule.data,
              s.timeZone,
              s.nextRunAt ?? now,
              new Date(now.getTime() + 62 * 86_400_000),
              s.runCount,
              5,
            )
          : s.nextRunAt && s.status === 'active'
            ? [s.nextRunAt]
            : [];
      return {
        id: s.id,
        contentId: s.contentId,
        contentTitle: s.content.title,
        name: s.name,
        kind: s.kind as ScheduleKind,
        status: s.status as ScheduleStatus,
        accountIds: s.accountIds,
        destinationIds: s.destinationIds,
        groupIds: s.groupIds,
        groupOptions: (s.groupOptions as GroupOptions | null) ?? null,
        providerOptions: s.providerOptions
          ? (bufferProviderOptionsSchema.safeParse(s.providerOptions).data ?? null)
          : null,
        rotation: s.rotationContentIds.map((cid) => ({
          id: cid,
          title: titles.get(cid) ?? '',
        })),
        timeZone: s.timeZone,
        startAt: s.startAt?.toISOString() ?? null,
        shiftedFrom: s.shiftedFrom?.toISOString() ?? null,
        recurrence: rule?.success ? rule.data : null,
        runCount: s.runCount,
        nextRunAt: s.nextRunAt?.toISOString() ?? null,
        lastRunAt: s.lastRunAt?.toISOString() ?? null,
        lastError: s.lastError,
        upcoming: upcoming.map((d) => d.toISOString()),
        createdBy: s.createdBy ? (names.get(s.createdBy) ?? null) : null,
        approvedBy: s.approvedBy ? (names.get(s.approvedBy) ?? null) : null,
        createdAt: s.createdAt.toISOString(),
        version: s.version,
      };
    });
  }

  async listSchedules(actor: StaffActor, contentId?: string): Promise<SocialScheduleView[]> {
    this.reader(actor);
    const rows = await this.prisma.db.socialSchedule.findMany({
      where: { organizationId: actor.organizationId, ...(contentId ? { contentId } : {}) },
      include: { content: { select: { title: true } } },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    return this.scheduleViews(actor, rows);
  }

  private async schedule(actor: StaffActor, id: string): Promise<ScheduleRow> {
    const s = await this.prisma.db.socialSchedule.findFirst({
      where: { id, organizationId: actor.organizationId },
      include: { content: { select: { title: true } } },
    });
    if (!s) throw Problem.notFound();
    return s;
  }

  async getSchedule(actor: StaffActor, id: string): Promise<SocialScheduleView> {
    this.reader(actor);
    const [v] = await this.scheduleViews(actor, [await this.schedule(actor, id)]);
    if (!v) throw Problem.notFound();
    return v;
  }

  /** Recurring rules must respect the business's minimum gap between posts. */
  private async checkRule(actor: StaffActor, rule: RecurrenceRule | null, timeZone: string) {
    if (!rule) return;
    const settings = await loadPublishingSettings(this.prisma.db, actor.organizationId);
    const gap = shortestGapMinutes(rule);
    if (gap < settings.minIntervalMinutes)
      throw Problem.validation([
        {
          path: 'recurrence',
          message: `Runs are ${String(gap)} minutes apart; the posting rules ask for at least ${String(settings.minIntervalMinutes)}.`,
        },
      ]);
    if (!nextOccurrence(rule, timeZone, new Date()))
      throw Problem.validation([
        { path: 'recurrence', message: 'This schedule has no future runs.' },
      ]);
  }

  /** Choosing groups by AI or eligibility paces them, which needs the business's limits. */
  private async checkGroupOptions(actor: StaffActor, o: GroupOptions | null | undefined) {
    if (!o || o.mode === 'manual') return;
    const p = await loadProtectionSettings(this.prisma.db, actor.organizationId);
    if (!p.groupLimits)
      throw Problem.validation([
        {
          path: 'groupOptions',
          message:
            'Set the group publishing limits (Group library → Limits and protection) before letting the CRM choose groups.',
        },
      ]);
  }

  /**
   * What stands in the way of a post at `at` (ADR 0074): X captions over 280 characters, the same
   * post on the same account within the duplicate window, and a time already taken, with the next
   * free one. Used by the preview and, again, when the schedule is saved.
   */
  private async precheck(
    actor: StaffActor,
    q: {
      content: ContentRow;
      schedule: {
        accountIds: string[];
        destinationIds: string[];
        groupIds: string[];
        captions: unknown;
        providerOptions?: unknown;
      };
      at: Date;
      scheduleId?: string | null;
      plan?: RunPlan;
    },
  ): Promise<{
    plan: RunPlan;
    duplicates: SocialDuplicate[];
    slot: Awaited<ReturnType<typeof findSlot>>;
  }> {
    const org = actor.organizationId;
    const plan =
      q.plan ??
      (await planRun(
        { prisma: this.prisma.db, store: null },
        { id: q.scheduleId ?? 'precheck', organizationId: org, ...q.schedule },
        q.content,
        { skipCuts: true },
      ));
    const ids = plan.targets.map((t) => t.accountId);
    if (!ids.length) return { plan, duplicates: [], slot: { free: true } };
    const settings = await loadPublishingSettings(this.prisma.db, org);
    const accounts = await this.prisma.db.socialAccount.findMany({
      where: { id: { in: ids }, organizationId: org },
      select: { id: true, name: true, platform: true },
    });
    const request = {
      organizationId: org,
      accounts,
      at: q.at,
      settings,
      ignore: { scheduleId: q.scheduleId ?? null },
    };
    const [duplicates, slot] = await Promise.all([
      findDuplicates(this.prisma.db, {
        ...request,
        contentId: q.content.id,
        fingerprints: new Map(plan.targets.map((t) => [t.accountId, t.fingerprint])),
      }),
      findSlot(this.prisma.db, request),
    ]);
    return { plan, duplicates, slot };
  }

  private refuseTooLong(plan: RunPlan): void {
    if (plan.tooLong.length)
      throw Problem.validation(
        plan.tooLong.map((x) => ({ path: 'captions', message: `${x.name}: ${x.message}` })),
      );
  }

  private refuseDuplicates(duplicates: SocialDuplicate[], timeZone: string): void {
    const d = duplicates[0];
    if (!d) return;
    const when = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(d.at));
    throw Problem.conflict(
      `Duplicate post: “${d.title}” ${d.state === 'published' ? 'went' : 'already goes'} to ${d.accountName} (${SOCIAL_PLATFORM_INFO[d.platform].label}) on ${when}${duplicates.length > 1 ? `, and to ${String(duplicates.length - 1)} more accounts` : ''}. Change the text or the files, choose another time, or confirm that it should be posted again.`,
    );
  }

  async createSchedule(
    actor: StaffActor,
    body: z.output<typeof socialScheduleInputSchema>,
  ): Promise<SocialScheduleView> {
    this.writer(actor);
    const content = await this.content(actor, body.contentId);
    if (content.status === 'archived')
      throw Problem.conflict('Archived content cannot be scheduled; restore it first.');
    await this.checkTargets(actor, body.accountIds, body.destinationIds, body.groupIds);
    let startAt = body.startAt ? new Date(body.startAt) : null;
    if (
      (body.kind === 'once' || body.kind === 'manual') &&
      startAt &&
      startAt.getTime() < Date.now() - 5 * 60_000
    )
      throw Problem.validation([{ path: 'startAt', message: 'Choose a time in the future.' }]);
    await this.checkRule(actor, body.kind === 'recurring' ? body.recurrence : null, body.timeZone);
    await this.checkGroupOptions(actor, body.groupOptions);
    await this.checkRotation(actor, body.rotationContentIds);
    const settings = await loadPublishingSettings(this.prisma.db, actor.organizationId);
    const approved = this.canApprove(actor) || !settings.requireApproval;
    const status: ScheduleStatus =
      body.kind === 'draft' ? 'draft' : approved ? 'active' : 'awaiting_approval';
    const now = new Date();
    // A time that is taken moves to the next free one, before anyone relies on it (ADR 0074).
    let shiftedFrom: Date | null = null;
    if (body.kind !== 'draft') {
      const check = await this.precheck(actor, {
        content,
        schedule: body,
        at:
          firstRun(
            { kind: body.kind, startAt, timeZone: body.timeZone, recurrence: body.recurrence },
            now,
          ) ?? now,
      });
      this.refuseTooLong(check.plan);
      if (!body.allowDuplicate) this.refuseDuplicates(check.duplicates, body.timeZone);
      if (body.kind === 'once' && startAt && !check.slot.free) {
        if (!check.slot.to)
          throw Problem.conflict(
            `${check.slot.accountName} has no free time in the 14 days after this one. Choose another time.`,
          );
        shiftedFrom = startAt;
        startAt = check.slot.to;
      }
    }
    const next =
      status === 'active'
        ? firstRun(
            { kind: body.kind, startAt, timeZone: body.timeZone, recurrence: body.recurrence },
            now,
          )
        : null;
    const id = await this.prisma.db.$transaction(async (tx) => {
      const s = await tx.socialSchedule.create({
        data: {
          organizationId: actor.organizationId,
          contentId: body.contentId,
          name: body.name,
          kind: body.kind,
          status,
          accountIds: body.accountIds,
          destinationIds: body.destinationIds,
          groupIds: body.groupIds,
          timeZone: body.timeZone,
          startAt,
          recurrence: body.recurrence ?? undefined,
          captions: body.captions,
          groupOptions: body.groupOptions ?? undefined,
          rotationContentIds: body.rotationContentIds,
          ...(body.providerOptions ? { providerOptions: body.providerOptions } : {}),
          allowDuplicate: body.allowDuplicate,
          shiftedFrom,
          nextRunAt: next,
          approvedBy: approved && status === 'active' ? actor.userId : null,
          approvedAt: approved && status === 'active' ? now : null,
          createdBy: actor.userId,
        },
      });
      if (content.status === 'draft' && status !== 'draft')
        await tx.socialContent.update({ where: { id: content.id }, data: { status: 'ready' } });
      await this.audited(tx, actor, 'social_schedule.created', 'social_schedule', s.id, {
        contentId: body.contentId,
        kind: body.kind,
        status,
        nextRunAt: next?.toISOString() ?? null,
        ...(shiftedFrom ? { shiftedFrom: shiftedFrom.toISOString() } : {}),
        ...(body.allowDuplicate ? { allowDuplicate: true } : {}),
        rotation: body.rotationContentIds.length,
      });
      return s.id;
    });
    return this.getSchedule(actor, id);
  }

  /** Library posts for an auto-schedule (ADR 0056): this business's, live and not archived. */
  private async checkRotation(actor: StaffActor, ids: string[]): Promise<void> {
    if (!ids.length) return;
    if (new Set(ids).size !== ids.length)
      throw Problem.validation([
        { path: 'rotationContentIds', message: 'A post is in the list twice.' },
      ]);
    const found = await this.prisma.db.socialContent.count({
      where: {
        organizationId: actor.organizationId,
        id: { in: ids },
        deletedAt: null,
        status: { not: 'archived' },
      },
    });
    if (found !== ids.length)
      throw Problem.validation([
        {
          path: 'rotationContentIds',
          message: 'Some of these posts were deleted or archived. Choose them again.',
        },
      ]);
  }

  async updateSchedule(
    actor: StaffActor,
    id: string,
    body: z.output<typeof socialSchedulePatchSchema>,
  ): Promise<SocialScheduleView> {
    this.writer(actor);
    const s = await this.schedule(actor, id);
    if (s.version !== body.version) throw Problem.conflict();
    if (s.status === 'cancelled' || s.status === 'completed')
      throw Problem.conflict('This schedule has ended; make a new one.');
    const { version, action, ...fields } = body;
    if (fields.accountIds || fields.destinationIds || fields.groupIds)
      await this.checkTargets(
        actor,
        fields.accountIds ?? s.accountIds,
        fields.destinationIds ?? s.destinationIds,
        fields.groupIds ?? s.groupIds,
      );
    const timeZone = fields.timeZone ?? s.timeZone;
    const recurrence =
      fields.recurrence !== undefined
        ? fields.recurrence
        : s.recurrence
          ? recurrenceSchema.parse(s.recurrence)
          : null;
    if (fields.recurrence !== undefined || fields.timeZone)
      await this.checkRule(actor, s.kind === 'recurring' ? recurrence : null, timeZone);
    if (fields.groupOptions) await this.checkGroupOptions(actor, fields.groupOptions);
    if (fields.rotationContentIds?.length) {
      if (s.kind !== 'recurring')
        throw Problem.validation([
          {
            path: 'rotationContentIds',
            message: 'Posting several library posts in turn needs a repeating schedule.',
          },
        ]);
      if (fields.rotationContentIds.includes(s.contentId))
        throw Problem.validation([
          { path: 'rotationContentIds', message: 'The first post is already in the list.' },
        ]);
      await this.checkRotation(actor, fields.rotationContentIds);
    }
    let startAt =
      fields.startAt !== undefined ? (fields.startAt ? new Date(fields.startAt) : null) : s.startAt;
    let status = s.status as ScheduleStatus;
    const now = new Date();
    let approvedBy = s.approvedBy;
    if (action === 'approve') {
      if (!this.canApprove(actor)) throw Problem.forbidden();
      if (s.status !== 'awaiting_approval' && s.status !== 'draft')
        throw Problem.conflict('Only schedules waiting for approval can be approved.');
      status = 'active';
      approvedBy = actor.userId;
    } else if (action === 'pause') {
      if (s.status !== 'active') throw Problem.conflict('Only running schedules can be paused.');
      status = 'paused';
    } else if (action === 'resume') {
      if (s.status !== 'paused') throw Problem.conflict('Only paused schedules can be resumed.');
      status = 'active';
    } else if (action === 'cancel') status = 'cancelled';
    // Editing what goes out needs approval again for people who cannot approve.
    const edited = Object.keys(fields).length > 0;
    const settings = await loadPublishingSettings(this.prisma.db, actor.organizationId);
    if (edited && status === 'active' && !this.canApprove(actor) && settings.requireApproval) {
      status = 'awaiting_approval';
      approvedBy = null;
    }
    // Changing where or when it goes, or letting it run, checks it again (ADR 0074).
    let shiftedFrom: Date | null = null;
    const moved = Boolean(
      fields.accountIds ?? fields.groupIds ?? fields.startAt ?? fields.recurrence,
    );
    const starts = action === 'approve' || action === 'resume';
    if (
      s.kind !== 'draft' &&
      s.runCount === 0 &&
      (status === 'active' || status === 'awaiting_approval') &&
      (moved || starts || fields.providerOptions !== undefined)
    ) {
      const check = await this.precheck(actor, {
        content: await this.content(actor, s.contentId),
        schedule: {
          accountIds: fields.accountIds ?? s.accountIds,
          destinationIds: fields.destinationIds ?? s.destinationIds,
          groupIds: fields.groupIds ?? s.groupIds,
          captions: s.captions,
          providerOptions:
            fields.providerOptions !== undefined ? fields.providerOptions : s.providerOptions,
        },
        at: firstRun({ kind: s.kind, startAt, timeZone, recurrence }, now) ?? now,
        scheduleId: id,
      });
      this.refuseTooLong(check.plan);
      if (moved && !(fields.allowDuplicate ?? s.allowDuplicate))
        this.refuseDuplicates(check.duplicates, timeZone);
      if (s.kind === 'once' && startAt && startAt > now && !check.slot.free && check.slot.to) {
        shiftedFrom = startAt;
        startAt = check.slot.to;
      }
    }
    const nextRunAt =
      status === 'active'
        ? s.kind === 'recurring' && recurrence
          ? nextOccurrence(recurrence, timeZone, new Date(now.getTime() - 1), s.runCount)
          : s.runCount > 0
            ? null
            : firstRun({ kind: s.kind, startAt, timeZone, recurrence }, now)
        : status === 'paused' || status === 'awaiting_approval'
          ? null
          : null;
    await this.prisma.db.$transaction(async (tx) => {
      const bumped = await tx.socialSchedule.updateMany({
        where: { id, version },
        data: {
          ...(fields.name !== undefined ? { name: fields.name } : {}),
          ...(fields.accountIds ? { accountIds: fields.accountIds } : {}),
          ...(fields.destinationIds ? { destinationIds: fields.destinationIds } : {}),
          ...(fields.groupIds ? { groupIds: fields.groupIds } : {}),
          ...(fields.groupOptions !== undefined
            ? { groupOptions: fields.groupOptions ?? Prisma.DbNull }
            : {}),
          ...(fields.rotationContentIds ? { rotationContentIds: fields.rotationContentIds } : {}),
          ...(fields.providerOptions !== undefined
            ? { providerOptions: fields.providerOptions ?? Prisma.DbNull }
            : {}),
          ...(fields.timeZone ? { timeZone: fields.timeZone } : {}),
          ...(fields.startAt !== undefined || shiftedFrom ? { startAt, shiftedFrom } : {}),
          ...(fields.allowDuplicate !== undefined ? { allowDuplicate: fields.allowDuplicate } : {}),
          ...(fields.recurrence !== undefined
            ? { recurrence: fields.recurrence ?? undefined }
            : {}),
          status: status === 'active' && !nextRunAt ? 'completed' : status,
          nextRunAt,
          approvedBy,
          approvedAt: approvedBy && approvedBy !== s.approvedBy ? now : undefined,
          version: { increment: 1 },
        },
      });
      if (!bumped.count) throw Problem.conflict();
      // Cancelling or pausing also stops runs already made that have not gone out.
      if (status === 'cancelled' || status === 'paused')
        await tx.socialPost.updateMany({
          where: { scheduleId: id, status: 'scheduled', scheduledFor: { gt: now } },
          data: {
            status: 'rejected',
            rejectReason: `Schedule ${status}.`,
            decidedBy: actor.userId,
            decidedAt: now,
          },
        });
      await this.audited(
        tx,
        actor,
        `social_schedule.${action ?? 'updated'}`,
        'social_schedule',
        id,
        {
          status: { from: s.status, to: status },
          fields: Object.keys(fields),
        },
      );
    });
    return this.getSchedule(actor, id);
  }

  // ───────────── Calendar ─────────────

  async calendar(
    actor: StaffActor,
    q: z.output<typeof socialCalendarQuerySchema>,
  ): Promise<SocialCalendarEvent[]> {
    this.reader(actor);
    const from = new Date(q.from);
    const to = new Date(q.to);
    const org = actor.organizationId;
    const contentFilter = {
      ...(q.brand ? { brand: q.brand } : {}),
      ...(q.campaign ? { campaign: q.campaign } : {}),
    };
    const hasContentFilter = Object.keys(contentFilter).length > 0;
    const posts = await this.prisma.db.socialPost.findMany({
      where: {
        organizationId: org,
        scheduledFor: { gte: from, lt: to },
        status: { notIn: ['rejected'] },
        ...(hasContentFilter ? { content: contentFilter } : {}),
        ...(q.platform ? { targets: { some: { platform: q.platform as never } } } : {}),
      },
      include: {
        targets: { select: { platform: true } },
        content: { select: { brand: true, campaign: true } },
        manualTasks: { select: { kind: true } },
      },
      take: 2000,
    });
    const kindOf = (status: string): SocialCalendarEvent['kind'] =>
      status === 'published'
        ? 'published'
        : status === 'partly_published'
          ? 'partly_published'
          : status === 'failed'
            ? 'failed'
            : status === 'manual'
              ? 'manual'
              : status === 'scheduled' || status === 'publishing'
                ? 'scheduled'
                : 'awaiting_approval';
    const events: SocialCalendarEvent[] = posts.map((p) => ({
      key: `post:${p.id}`,
      kind: kindOf(p.status),
      at: p.scheduledFor.toISOString(),
      title: p.brief,
      platforms: [
        ...new Set([...p.targets.map((t) => t.platform), ...p.manualTasks.map((m) => m.kind)]),
      ],
      postId: p.id,
      scheduleId: p.scheduleId,
      taskId: null,
      contentId: p.contentId,
      brand: p.content?.brand ?? null,
      campaign: p.content?.campaign ?? null,
      movable:
        (p.status === 'scheduled' || p.status === 'awaiting_approval') &&
        p.scheduledFor > new Date(),
      version: p.version,
    }));
    // Future runs of recurring schedules that are not posts yet.
    const schedules = await this.prisma.db.socialSchedule.findMany({
      where: {
        organizationId: org,
        status: { in: ['active', 'awaiting_approval'] },
        ...(hasContentFilter ? { content: contentFilter } : {}),
      },
      include: { content: { select: { title: true, brand: true, campaign: true } } },
    });
    const now = new Date();
    for (const s of schedules) {
      const where = await resolveDestinations(this.prisma.db, org, s);
      const accounts = where.accountIds.length
        ? await this.prisma.db.socialAccount.findMany({
            where: { id: { in: where.accountIds }, organizationId: org },
            select: { platform: true },
          })
        : [];
      const destinations = where.destinationIds.length
        ? await this.prisma.db.socialDestination.findMany({
            where: { id: { in: where.destinationIds }, organizationId: org },
            select: { kind: true },
          })
        : [];
      const platforms = [
        ...new Set([...accounts.map((a) => a.platform), ...destinations.map((d) => d.kind)]),
      ];
      if (q.platform && !platforms.includes(q.platform)) continue;
      let runs: Date[] = [];
      if (s.kind === 'recurring' && s.recurrence) {
        const rule = recurrenceSchema.safeParse(s.recurrence);
        if (rule.success) {
          // From the next run, so run n of an auto-schedule shows the post it will use.
          runs = occurrencesBetween(rule.data, s.timeZone, s.nextRunAt ?? now, to, s.runCount, 400);
        }
      } else if (
        s.status === 'awaiting_approval' &&
        s.startAt &&
        s.startAt >= from &&
        s.startAt < to
      )
        runs = [s.startAt];
      const turn = [s.contentId, ...s.rotationContentIds];
      const rotated = s.rotationContentIds.length
        ? new Map(
            (
              await this.prisma.db.socialContent.findMany({
                where: { organizationId: org, id: { in: s.rotationContentIds } },
                select: { id: true, title: true },
              })
            ).map((c) => [c.id, c.title]),
          )
        : null;
      for (const [i, at] of runs.entries()) {
        if (at < from) continue;
        const cid = turn[(s.runCount + i) % turn.length] ?? s.contentId;
        const title =
          rotated && cid !== s.contentId ? (rotated.get(cid) ?? s.content.title) : s.content.title;
        events.push({
          key: `run:${s.id}:${at.toISOString()}`,
          kind: s.status === 'awaiting_approval' ? 'awaiting_approval' : 'recurring',
          at: at.toISOString(),
          title: rotated ? `${s.name ? `${s.name} · ` : ''}${title}` : (s.name ?? s.content.title),
          platforms,
          postId: null,
          scheduleId: s.id,
          taskId: null,
          contentId: cid,
          brand: s.content.brand,
          campaign: s.content.campaign,
          movable: false,
          version: null,
        });
      }
    }
    return events.sort((a, b) => a.at.localeCompare(b.at));
  }

  /** Drag and drop: a single scheduled post (not a recurring run) to another time. */
  async move(
    actor: StaffActor,
    body: z.output<typeof calendarMoveSchema>,
  ): Promise<{ scheduledFor: string; shiftedFrom: string | null }> {
    this.writer(actor);
    const p = await this.prisma.db.socialPost.findFirst({
      where: { id: body.postId, organizationId: actor.organizationId },
      include: {
        targets: {
          where: { status: 'pending' },
          select: { account: { select: { id: true, name: true, platform: true } } },
        },
      },
    });
    if (!p) throw Problem.notFound();
    if (p.version !== body.version) throw Problem.conflict();
    if (!['scheduled', 'awaiting_approval', 'draft_failed'].includes(p.status))
      throw Problem.conflict('Only posts that have not gone out can be moved.');
    const asked = new Date(body.scheduledFor);
    if (asked.getTime() < Date.now() + 60_000)
      throw Problem.validation([{ path: 'scheduledFor', message: 'Choose a time in the future.' }]);
    const slot = p.targets.length
      ? await findSlot(this.prisma.db, {
          organizationId: actor.organizationId,
          accounts: p.targets.map((t) => t.account),
          at: asked,
          settings: await loadPublishingSettings(this.prisma.db, actor.organizationId),
          ignore: { postId: p.id },
        })
      : { free: true as const };
    const at = slot.free ? asked : (slot.to ?? asked);
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.socialPost.updateMany({
        where: { id: p.id, version: body.version },
        data: { scheduledFor: at, version: { increment: 1 } },
      });
      if (!r.count) throw Problem.conflict();
      await tx.socialPostTarget.updateMany({
        where: { postId: p.id, status: 'pending' },
        data: { notBefore: null },
      });
      await tx.socialManualTask.updateMany({
        where: { postId: p.id, status: 'pending' },
        data: { dueAt: at, notifiedAt: null },
      });
      await this.audited(tx, actor, 'social_post.rescheduled', 'social_post', p.id, {
        from: p.scheduledFor.toISOString(),
        to: at.toISOString(),
      });
    });
    return {
      scheduledFor: at.toISOString(),
      shiftedFrom: at > asked ? asked.toISOString() : null,
    };
  }

  // ───────────── History ─────────────

  async history(
    actor: StaffActor,
    q: z.output<typeof socialHistoryQuerySchema>,
  ): Promise<{ rows: SocialHistoryRow[]; more: boolean }> {
    this.reader(actor);
    const take = 50;
    const rows = await this.prisma.db.socialPostTarget.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(q.status === 'all'
          ? { status: { in: ['published', 'failed', 'skipped'] } }
          : { status: q.status }),
        ...(q.platform ? { platform: q.platform as never } : {}),
        ...(q.contentId ? { post: { contentId: q.contentId } } : {}),
      },
      include: {
        account: { select: { name: true } },
        bufferJob: { select: { status: true, note: true, lastError: true } },
        post: {
          select: {
            scheduledFor: true,
            contentId: true,
            scheduleId: true,
            brief: true,
            content: { select: { title: true } },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
      skip: (q.page - 1) * take,
      take: take + 1,
    });
    return {
      rows: rows.slice(0, take).map((t) => ({
        targetId: t.id,
        postId: t.postId,
        contentId: t.post.contentId,
        contentTitle: t.post.content?.title ?? t.post.brief,
        scheduleId: t.post.scheduleId,
        accountName: t.account.name,
        platform: t.platform,
        status: (['published', 'failed', 'skipped'].includes(t.status)
          ? t.status
          : 'pending') as SocialHistoryRow['status'],
        scheduledFor: t.post.scheduledFor.toISOString(),
        publishedAt: t.publishedAt?.toISOString() ?? null,
        url: t.url,
        error: t.error,
        attempts: t.attempts,
        externalId: t.externalId,
        buffer: t.bufferJob
          ? { status: t.bufferJob.status, note: t.bufferJob.lastError ?? t.bufferJob.note }
          : null,
      })),
      more: rows.length > take,
    };
  }

  /** Republish one finished post's content now to the same accounts (reuses stored files). */
  async retryTarget(actor: StaffActor, targetId: string): Promise<void> {
    this.writer(actor);
    const t = await this.prisma.db.socialPostTarget.findFirst({
      where: { id: targetId, organizationId: actor.organizationId },
      include: { post: true },
    });
    if (!t) throw Problem.notFound();
    if (t.status !== 'failed' && t.status !== 'skipped')
      throw Problem.conflict('Only failed or skipped publications can be tried again.');
    if (!this.canApprove(actor) && t.post.decidedBy === null)
      throw Problem.forbidden('An approver must approve this post first.');
    // A skipped post was held back by a pause or the posting rules: tried again now, it must
    // pass them as they are now, so changing the rules is enough to send it.
    const held = (await openHolds(this.prisma.db, actor.organizationId)).accounts.get(t.accountId);
    if (held) throw Problem.conflict(`Publishing on this account is paused: ${held}`);
    let notBefore: Date | null = null;
    if (t.status === 'skipped' && t.post.contentId) {
      const settings = await loadPublishingSettings(this.prisma.db, actor.organizationId);
      const now = new Date();
      const slot = await freeSlotFor(this.prisma.db, {
        organizationId: actor.organizationId,
        accountId: t.accountId,
        slot: now,
        settings,
        excludePostId: t.postId,
      });
      if (slot > now) notBefore = slot;
      const block = await complianceBlock(this.prisma.db, {
        organizationId: actor.organizationId,
        accountId: t.accountId,
        contentId: t.post.contentId,
        fingerprint: t.fingerprint,
        slot,
        settings,
        scheduleId: t.post.scheduleId,
        excludePostId: t.postId,
      });
      if (block) throw Problem.conflict(block);
    }
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialPostTarget.update({
        where: { id: t.id },
        data: { status: 'pending', attempts: 0, error: null, failureKind: null, notBefore },
      });
      // A post that went to X through Buffer (ADR 0070) is tried again in the Buffer queue.
      await tx.socialBufferJob.updateMany({
        where: { targetId: t.id, status: { in: ['failed', 'cancelled'] } },
        data: {
          status: 'waiting_for_buffer',
          nextAttemptAt: new Date(),
          attempts: 0,
          lastError: null,
          errorCode: null,
          note: null,
          delayed: false,
          bufferPostId: null,
          nextCheckAt: null,
          version: { increment: 1 },
        },
      });
      await tx.socialPost.update({
        where: { id: t.postId },
        data: { status: 'scheduled', scheduledFor: new Date(), version: { increment: 1 } },
      });
      await this.audited(tx, actor, 'social_post.retry', 'social_post', t.postId, { targetId });
    });
  }

  // ───────────── Manual tasks ─────────────

  async tasks(actor: StaffActor, status: ManualTaskStatus | 'all'): Promise<ManualTaskView[]> {
    this.reader(actor);
    const rows = await this.prisma.db.socialManualTask.findMany({
      where: { organizationId: actor.organizationId, ...(status === 'all' ? {} : { status }) },
      include: {
        post: {
          select: {
            contentId: true,
            content: { select: { title: true, media: { orderBy: { position: 'asc' } } } },
          },
        },
      },
      orderBy: { dueAt: status === 'pending' ? 'asc' : 'desc' },
      take: 200,
    });
    const [names, identities] = await Promise.all([
      this.names(
        actor,
        rows.map((r) => r.doneBy),
      ),
      this.prisma.db.socialGroupIdentity.findMany({
        where: {
          organizationId: actor.organizationId,
          id: { in: rows.flatMap((r) => (r.identityId ? [r.identityId] : [])) },
        },
        select: { id: true, name: true },
      }),
    ]);
    const identityName = new Map(identities.map((i) => [i.id, i.name]));
    return rows.map((t) => ({
      id: t.id,
      postId: t.postId,
      contentId: t.post.contentId,
      contentTitle: t.post.content?.title ?? null,
      destinationId: t.destinationId,
      kind: t.kind,
      destinationName: t.destinationName,
      destinationUrl: t.destinationUrl,
      reason: t.reason,
      caption: t.caption,
      media: (t.post.content?.media ?? []).map((m) => this.fileView(m)),
      dueAt: t.dueAt.toISOString(),
      status: t.status as ManualTaskStatus,
      score: t.score,
      refCode: t.refCode,
      problem: t.problem,
      identityId: t.identityId,
      identityName: t.identityId ? (identityName.get(t.identityId) ?? null) : null,
      doneBy: t.doneBy ? (names.get(t.doneBy) ?? null) : null,
      doneAt: t.doneAt?.toISOString() ?? null,
      postedUrl: t.postedUrl,
      note: t.note,
    }));
  }

  async updateTask(
    actor: StaffActor,
    id: string,
    body: z.output<typeof manualTaskPatchSchema>,
  ): Promise<void> {
    this.writer(actor);
    const t = await this.prisma.db.socialManualTask.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!t) throw Problem.notFound();
    if (t.status === 'held' && body.status === 'pending')
      throw Problem.conflict('Publishing there is paused: an administrator must resume it first.');
    if (body.status === 'rejected' && !isGroupKind(t.kind))
      throw Problem.validation([
        { path: 'status', message: 'Only group posts can be rejected by moderators.' },
      ]);
    const done = body.status !== 'pending';
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialManualTask.update({
        where: { id },
        data: {
          status: body.status,
          postedUrl: body.postedUrl,
          note: body.note,
          problem: body.problem ?? t.problem,
          doneBy: done ? actor.userId : null,
          doneAt: done ? new Date() : null,
        },
      });
      // A post is only reported published once a person confirms it (ADR 0054); rejections and
      // warnings pause publishing there.
      await this.groups.afterTaskReport(tx, actor, t, body.status, body.problem);
      if (body.status === 'done') {
        const post = await tx.socialPost.findUnique({
          where: { id: t.postId },
          select: { contentId: true },
        });
        if (post?.contentId)
          await tx.socialContent.update({
            where: { id: post.contentId },
            data: { publishCount: { increment: 1 }, lastPublishedAt: new Date() },
          });
      }
      await this.audited(tx, actor, `social_manual_task.${body.status}`, 'social_manual_task', id, {
        destination: t.destinationName,
        postedUrl: body.postedUrl,
        problem: body.problem,
      });
    });
  }

  /**
   * Moves a pending (or paused) task to another time (ADR 0058). A group task must still fit its
   * posting account's limits at the new time: otherwise the next time that fits is offered.
   */
  async rescheduleTask(
    actor: StaffActor,
    id: string,
    body: z.output<typeof manualTaskRescheduleSchema>,
  ): Promise<{ dueAt: string }> {
    this.writer(actor);
    const t = await this.prisma.db.socialManualTask.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!t) throw Problem.notFound();
    if (t.status !== 'pending' && t.status !== 'held')
      throw Problem.conflict('Only a task still waiting to be posted can be moved.');
    const now = Date.now();
    const at = new Date(body.dueAt);
    if (at.getTime() < now - 60_000)
      throw Problem.validation([{ path: 'dueAt', message: 'Choose a time in the future.' }]);
    if (at.getTime() > now + 60 * 86_400_000)
      throw Problem.validation([
        { path: 'dueAt', message: 'Choose a time within the next 60 days.' },
      ]);
    if (isGroupKind(t.kind)) {
      const settings = await loadProtectionSettings(this.prisma.db, actor.organizationId);
      const limits = settings.groupLimits;
      if (!limits)
        throw Problem.conflict('Group limits are not set: an administrator must set them first.');
      const scope = paceScope(t.kind, t.identityId);
      const existing = await existingGroupTimes(
        this.prisma.db,
        actor.organizationId,
        new Date(now),
      );
      // This task's own current time does not count against its new one.
      const mine = existing.get(scope) ?? [];
      const i = mine.indexOf(t.dueAt.getTime());
      if (i >= 0) mine.splice(i, 1);
      const per24h = !settings.enforceDailyLimit
        ? 1_000_000
        : t.kind === 'linkedin_group'
          ? (limits.maxPer24hLinkedin ?? limits.maxPer24h)
          : limits.maxPer24h;
      const fit = distribute(
        [{ id: t.id, scope, max24h: per24h }],
        at.getTime(),
        { ...limits, maxPerCampaign: 1 },
        existing,
      ).planned[0];
      if (!fit) throw Problem.conflict('No time within 60 days fits the group posting limits.');
      if (fit.at - at.getTime() > 60_000)
        throw Problem.conflict(
          `That time is over the group posting limits for this account. The next time that fits is ${new Date(fit.at).toISOString()}.`,
        );
    }
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialManualTask.update({ where: { id }, data: { dueAt: at } });
      await this.audited(tx, actor, 'social_manual_task.rescheduled', 'social_manual_task', id, {
        destination: t.destinationName,
        from: t.dueAt.toISOString(),
        to: at.toISOString(),
      });
    });
    return { dueAt: at.toISOString() };
  }

  // ───────────── Dashboard ─────────────

  async dashboard(actor: StaffActor): Promise<SocialDashboardView> {
    this.reader(actor);
    const org = actor.organizationId;
    const db = this.prisma.db;
    const now = new Date();
    const month = new Date(now.getTime() - 30 * 86_400_000);
    const [
      total,
      templates,
      archived,
      scheduled,
      awaiting,
      published,
      failed,
      targetGroups,
      activeRecurring,
      pausedRecurring,
      manualPending,
      accounts,
      manualDest,
    ] = await Promise.all([
      db.socialContent.count({ where: { organizationId: org, deletedAt: null } }),
      db.socialContent.count({ where: { organizationId: org, deletedAt: null, isTemplate: true } }),
      db.socialContent.count({
        where: { organizationId: org, deletedAt: null, status: 'archived' },
      }),
      db.socialPost.count({
        where: { organizationId: org, status: { in: ['scheduled', 'publishing'] } },
      }),
      db.socialPost.count({ where: { organizationId: org, status: 'awaiting_approval' } }),
      db.socialPost.count({
        where: { organizationId: org, status: { in: ['published', 'partly_published'] } },
      }),
      db.socialPost.count({ where: { organizationId: org, status: 'failed' } }),
      db.socialPostTarget.groupBy({
        by: ['platform', 'status'],
        where: {
          organizationId: org,
          updatedAt: { gte: month },
          status: { in: ['published', 'failed'] },
        },
        _count: { _all: true },
      }),
      db.socialSchedule.count({
        where: { organizationId: org, kind: 'recurring', status: 'active' },
      }),
      db.socialSchedule.count({
        where: { organizationId: org, kind: 'recurring', status: 'paused' },
      }),
      db.socialManualTask.count({ where: { organizationId: org, status: 'pending' } }),
      db.socialAccount.findMany({
        where: { organizationId: org },
        select: {
          id: true,
          parentId: true,
          enabled: true,
          credentialsEnc: true,
          name: true,
          platform: true,
          tokenExpiresAt: true,
          signInExpiresAt: true,
          lastError: true,
        },
      }),
      db.socialDestination.count({
        where: { organizationId: org, deletedAt: null, enabled: true },
      }),
    ]);
    const byPlatform = new Map<string, { published: number; failed: number }>();
    let ok = 0;
    let bad = 0;
    for (const g of targetGroups) {
      const row = byPlatform.get(g.platform) ?? { published: 0, failed: 0 };
      if (g.status === 'published') {
        row.published += g._count._all;
        ok += g._count._all;
      } else {
        row.failed += g._count._all;
        bad += g._count._all;
      }
      byPlatform.set(g.platform, row);
    }
    const upcoming = (
      await this.calendar(actor, {
        from: now.toISOString(),
        to: new Date(now.getTime() + 14 * 86_400_000).toISOString(),
      })
    )
      .filter(
        (e) =>
          e.kind === 'scheduled' ||
          e.kind === 'recurring' ||
          e.kind === 'manual' ||
          e.kind === 'awaiting_approval',
      )
      .slice(0, 10);
    const failures = await this.history(actor, { status: 'failed', page: 1 });
    const signIns = accounts
      .filter((a) => a.enabled && !a.parentId)
      .flatMap((a): SocialSignInWarning[] => {
        const st = signInStatus(a, now);
        return st.state === 'expired' || st.state === 'expiring'
          ? [
              {
                accountId: a.id,
                accountName: a.name,
                platform: a.platform,
                expiresAt: st.end?.toISOString() ?? null,
                state: st.state,
              },
            ]
          : [];
      })
      .sort((a, b) => (a.expiresAt ?? '').localeCompare(b.expiresAt ?? ''));
    return {
      signIns,
      library: { total, templates, archived },
      posts: {
        scheduled,
        awaitingApproval: awaiting,
        published,
        failed,
        successRate: ok + bad ? Math.round((ok / (ok + bad)) * 100) : null,
      },
      activeRecurring,
      pausedRecurring,
      manualPending,
      accounts: {
        // An Instagram account is connected through its Facebook Page's token (ADR 0057).
        connected: accounts.filter((a) => {
          const p = a.parentId ? accounts.find((x) => x.id === a.parentId) : null;
          return (
            a.enabled && (a.parentId ? Boolean(p?.enabled && p.credentialsEnc) : a.credentialsEnc)
          );
        }).length,
        expiringSoon: signIns.length,
        withErrors: accounts.filter((a) => a.lastError).length,
        manual: manualDest,
      },
      upcoming,
      recentFailures: failures.rows.slice(0, 5),
      byPlatform: [...byPlatform].map(([platform, v]) => ({ platform, ...v })),
      engagement: null,
    };
  }

  /** Preview of where a schedule would go and why (manual or skipped), without saving. */
  async previewSchedule(
    actor: StaffActor,
    body: z.output<typeof socialScheduleInputSchema>,
  ): Promise<SocialSchedulePreview> {
    this.reader(actor);
    const content = await this.content(actor, body.contentId);
    const plan = await planRun(
      { prisma: this.prisma.db, store: null },
      { id: 'preview', organizationId: actor.organizationId, ...body },
      content,
      { skipCuts: true },
    );
    const first =
      firstRun(
        {
          kind: body.kind,
          startAt: body.startAt ? new Date(body.startAt) : null,
          timeZone: body.timeZone,
          recurrence: body.recurrence,
        },
        new Date(),
      ) ?? new Date();
    // The first run's groups, checked and paced exactly as the worker will (ADR 0054).
    const prepared = await prepareGroups(
      this.social.deps,
      { organizationId: actor.organizationId, groupOptions: body.groupOptions },
      content,
      plan.groups,
      first,
      { allowAiCalls: false },
    );
    const existing = prepared?.limits
      ? await existingGroupTimes(this.prisma.db, actor.organizationId, first)
      : new Map<string, number[]>();
    const paced = prepared
      ? paceGroups(
          prepared.keep,
          first,
          prepared.limits,
          prepared.options,
          existing,
          prepared.enforceDailyLimit,
        )
      : { planned: [], dropped: [] };
    const check = await this.precheck(actor, { content, schedule: body, at: first, plan });
    const groupReason =
      'Facebook and LinkedIn offer no official API to post in groups, so it is posted by hand.';
    return {
      automatic: plan.targets.map((t) => ({ accountId: t.accountId, platform: t.platform })),
      manual: [
        ...plan.manual.map((m) => ({ name: m.name, reason: m.reason })),
        ...paced.planned.map((p) => ({ name: p.group.name, reason: groupReason })),
      ],
      groups: {
        configured: Boolean(prepared?.limits),
        planned: paced.planned.map((p) => ({
          destinationId: p.group.destinationId,
          name: p.group.name,
          kind: p.group.kind,
          dueAt: p.at.toISOString(),
          score: p.group.score,
          identityName: p.group.identityName,
        })),
        dropped: [...paced.dropped, ...(prepared?.dropped ?? [])].map((d) => ({
          destinationId: d.group.destinationId,
          name: d.group.name,
          reason: d.reason,
        })),
      },
      duplicates: check.duplicates,
      shift:
        body.kind !== 'now' && !check.slot.free && check.slot.to
          ? {
              from: first.toISOString(),
              to: check.slot.to.toISOString(),
              gapMinutes: check.slot.gapMinutes,
              accountName: check.slot.accountName,
            }
          : null,
      tooLong: check.plan.tooLong.map((x) => ({
        accountId: x.accountId,
        accountName: x.name,
        length: xWeightedLength(x.caption.trim()),
        message: x.message,
      })),
    };
  }

  // ───────────── Simplified publishing (ADR 0061) ─────────────

  /** "Use this photo for": every platform (empty list) or the chosen ones. */
  async setFilePlatforms(
    actor: StaffActor,
    id: string,
    fileId: string,
    platforms: string[],
  ): Promise<SocialContentView> {
    this.writer(actor);
    const c = await this.content(actor, id);
    if (!c.media.some((m) => m.id === fileId)) throw Problem.notFound();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialMediaFile.update({ where: { id: fileId }, data: { platforms } });
      await tx.socialContent.update({ where: { id }, data: { version: { increment: 1 } } });
      await this.audited(tx, actor, 'social_content.file_platforms', 'social_content', id, {
        fileId,
        platforms,
      });
    });
    return this.getContent(actor, id);
  }

  /**
   * A photo cut to one platform's recommended size, as it will be published (ADR 0061). The cut is
   * made once and kept; the original stays untouched.
   */
  async platformPreview(
    actor: StaffActor,
    fileId: string,
    platform: string,
    res: Response,
    type?: string,
  ): Promise<void> {
    this.reader(actor);
    if (!(platform in PLATFORM_FORMATS)) throw Problem.notFound();
    const f = await this.prisma.db.socialMediaFile.findFirst({
      where: { id: fileId, organizationId: actor.organizationId },
    });
    if (!f || f.kind !== 'image') throw Problem.notFound();
    const target = platform as FormatTarget;
    // The format's size when one is asked for (ADR 0062), else the platform's usual photo size.
    const spec =
      type && (POST_TYPES as readonly string[]).includes(type)
        ? formatSpec(target, type as PostType)
        : null;
    const fallback = SOCIAL_PLATFORM_INFO[target].image;
    const { width, height } = spec?.width ? spec : fallback;
    const cuts = await ensureCutSizes(this.social.deps, f, [{ width, height }]);
    const key = cuts[`${String(width)}x${String(height)}`];
    if (!key) throw Problem.notFound();
    const obj = await this.media.storage().get(key);
    sendStoredFile(
      res,
      {
        body: obj.body,
        fileName: `${platform}-${String(width)}x${String(height)}.jpg`,
        mimeType: 'image/jpeg',
        contentLength: obj.contentLength,
      },
      { download: false },
    );
  }

  /**
   * Publishing History (ADR 0061): every publication by platform, account or group and date, with
   * five plain statuses. Automatic posts count as published only once the platform returned the
   * post; manual ones only once a person confirmed them.
   */
  async results(
    actor: StaffActor,
    q: z.output<typeof socialResultsQuerySchema>,
  ): Promise<{ rows: SocialResultRow[]; more: boolean; counts: Record<ResultStatus, number> }> {
    this.reader(actor);
    const org = actor.organizationId;
    const take = 400;
    const [targets, tasks] = await Promise.all([
      this.prisma.db.socialPostTarget.findMany({
        where: { organizationId: org, post: { status: { notIn: ['rejected', 'draft_failed'] } } },
        include: {
          account: { select: { name: true } },
          bufferJob: { select: { status: true, note: true, lastError: true } },
          post: {
            select: {
              id: true,
              scheduledFor: true,
              contentId: true,
              brief: true,
              content: { select: { title: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take,
      }),
      this.prisma.db.socialManualTask.findMany({
        where: { organizationId: org },
        include: {
          post: {
            select: {
              id: true,
              contentId: true,
              brief: true,
              content: {
                select: { title: true, media: { orderBy: { position: 'asc' } } },
              },
            },
          },
        },
        orderBy: { dueAt: 'desc' },
        take,
      }),
    ]);
    const now = Date.now();
    const rows: SocialResultRow[] = [
      ...targets.map((t): SocialResultRow => {
        const status: ResultStatus =
          t.status === 'published'
            ? 'published'
            : t.status === 'failed' || t.status === 'skipped'
              ? 'failed'
              : 'scheduled';
        return {
          id: `t:${t.id}`,
          kind: 'automatic',
          postId: t.postId,
          contentId: t.post.contentId,
          title: t.post.content?.title ?? t.post.brief,
          platform: t.platform,
          destination: t.account.name,
          destinationUrl: null,
          postType: t.postType,
          scheduledAt: t.post.scheduledFor.toISOString(),
          publishedAt: t.publishedAt?.toISOString() ?? null,
          status,
          url: t.url,
          error:
            t.status === 'skipped'
              ? `Not published: ${t.error ?? 'skipped.'}`
              : t.status === 'pending' && t.error
                ? `Trying again: ${t.error}`
                : t.status === 'failed' || t.status === 'published'
                  ? t.error
                  : null,
          waitsUntil:
            t.status === 'pending' && t.notBefore && t.notBefore > t.post.scheduledFor
              ? t.notBefore.toISOString()
              : null,
          canRetry: t.status === 'failed' || t.status === 'skipped',
          caption: null,
          media: [],
          buffer: t.bufferJob
            ? { status: t.bufferJob.status, note: t.bufferJob.lastError ?? t.bufferJob.note }
            : null,
        };
      }),
      ...tasks.map((t): SocialResultRow => {
        // The files meant for this place: a video-only platform (YouTube) gets only the videos.
        const all = (t.post.content?.media ?? [])
          .filter((m) => !m.platforms.length || m.platforms.includes(t.kind))
          .map((m) => this.fileView(m));
        const files = t.kind === 'youtube' ? all.filter((m) => m.kind === 'video') : all;
        const status: ResultStatus =
          t.status === 'done'
            ? 'published'
            : t.status === 'moderation'
              ? 'moderation'
              : t.status === 'skipped' || t.status === 'rejected'
                ? 'failed'
                : t.status === 'pending' && t.dueAt.getTime() > now
                  ? 'scheduled'
                  : 'manual_action';
        return {
          id: `m:${t.id}`,
          kind: 'manual',
          postId: t.postId,
          contentId: t.post.contentId,
          title: t.post.content?.title ?? t.post.brief,
          platform: t.kind,
          destination: t.destinationName,
          destinationUrl: t.destinationUrl,
          postType: files.some((m) => m.kind === 'video') ? 'video' : files.length ? 'photo' : null,
          scheduledAt: t.dueAt.toISOString(),
          publishedAt: t.status === 'done' ? (t.doneAt?.toISOString() ?? null) : null,
          status,
          url: t.postedUrl,
          error:
            t.status === 'rejected'
              ? `Rejected by the group's moderators${t.note ? `: ${t.note}` : '.'}`
              : t.status === 'skipped'
                ? `Not posted${t.note ? `: ${t.note}` : '.'}`
                : t.status === 'held'
                  ? `Publishing here is paused${t.problem ? `: ${t.problem}` : '.'}`
                  : null,
          waitsUntil: null,
          canRetry: false,
          caption: t.caption,
          media: files,
          buffer: null,
        };
      }),
    ];
    rows.sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
    const counts = Object.fromEntries(RESULT_STATUSES.map((st) => [st, 0])) as Record<
      ResultStatus,
      number
    >;
    for (const r of rows) counts[r.status]++;
    const needle = q.q?.toLowerCase();
    const shown = rows.filter(
      (r) =>
        (q.status === 'all' || r.status === q.status) &&
        (!needle ||
          r.title.toLowerCase().includes(needle) ||
          r.destination.toLowerCase().includes(needle)),
    );
    const size = 50;
    const start = (q.page - 1) * size;
    return { rows: shown.slice(start, start + size), more: shown.length > start + size, counts };
  }

  /**
   * Create AI Post (ADR 0061): from one instruction the text AI writes the title, caption and
   * hashtags with the saved company details, and the image AI draws the advert (with the saved
   * logo). The result is a draft in the Content Library for the person to edit and approve;
   * regenerating replaces the text, the picture, or both.
   */
  async aiPost(
    actor: StaffActor,
    body: z.output<typeof socialAiPostSchema>,
  ): Promise<SocialAiPostView> {
    this.writer(actor);
    const deps = this.social.deps;
    const settings = await loadAiSettings(deps.prisma, actor.organizationId);
    const view = aiView(settings);
    if (!view.ready.text)
      throw Problem.notConfigured(
        'No text AI is set up. An admin adds an API key in Connected Accounts → AI settings.',
      );
    const existing = body.contentId ? await this.content(actor, body.contentId) : null;
    const usage = usageRecorder(deps.prisma, actor.organizationId, 'ai_post', actor.userId);
    const logo =
      settings.logoKey && deps.store
        ? await deps.store.bytes(settings.logoKey).catch(() => null)
        : null;
    let draft;
    try {
      draft = await writeAiPost(fetch, deps.keyring, settings, body.instruction, {
        withLogo: Boolean(logo),
        onUsage: usage,
      });
    } catch (e) {
      if (e instanceof AiQuotaError || e instanceof SocialApiError)
        throw Problem.validation([{ path: 'instruction', message: e.message }]);
      throw e;
    }
    let id = existing?.id ?? null;
    if (!existing || body.part !== 'image') {
      id = await this.prisma.db.$transaction(async (tx) => {
        const data = {
          title: draft.title,
          caption: draft.caption,
          hashtags: draft.hashtags,
          // The instruction also tells AI group selection what the post is about.
          objective: body.instruction.slice(0, 300),
          postType: body.postType,
          aiImageSize: body.imageSize,
        };
        const c = existing
          ? await tx.socialContent.update({
              where: { id: existing.id },
              data: { ...data, version: { increment: 1 } },
            })
          : await tx.socialContent.create({
              data: {
                ...data,
                brand: body.brand,
                status: 'draft',
                organizationId: actor.organizationId,
                createdBy: actor.userId,
              },
            });
        await this.audited(tx, actor, 'social_content.ai_post', 'social_content', c.id, {
          provider: settings.textProvider,
          regenerated: Boolean(existing),
          part: body.part,
        });
        return c.id;
      });
    }
    if (!id) throw Problem.notFound();
    let imageNote: string | null = null;
    if (body.withImage && body.part !== 'text') {
      if (!view.ready.image)
        imageNote =
          'AI pictures are off or no OpenAI key is saved (AI settings). Upload a photo instead.';
      else {
        try {
          // The size asked for by hand, else the format's own shape (ADR 0062), else 4:5.
          const asked = parseImageSize(body.imageSize);
          const shape = asked ?? aiShape(body.postType);
          const size = generationSize(settings.imageModel, shape.width, shape.height);
          const bytes = await drawImage(fetch, deps.keyring, settings, draft.imagePrompt, size, {
            onUsage: usage,
            references: logo ? [{ bytes: logo, name: 'logo.png', mimeType: 'image/png' }] : [],
          });
          const current = await this.content(actor, id);
          const old = current.media.find((m) => m.name.startsWith('AI picture'));
          await this.uploadMedia(
            actor,
            id,
            {
              buffer: Buffer.from(bytes),
              mimetype: 'image/jpeg',
              originalname: 'AI picture.jpg',
              size: bytes.byteLength,
            },
            old?.id ?? null,
          );
        } catch (e) {
          if (e instanceof AiQuotaError || e instanceof SocialApiError) imageNote = e.message;
          else throw e;
        }
      }
    }
    return { content: await this.getContent(actor, id), imageNote };
  }
}
