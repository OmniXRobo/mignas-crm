import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import {
  aiCategorize,
  groupStats,
  holdText,
  libraryGroups,
  loadProtectionSettings,
  openHold,
  openHolds,
  rankGroups,
  recommendResult,
} from '@flydesk/social';
import {
  GROUP_KINDS,
  type groupBulkActionSchema,
  type GroupBulkResult,
  type groupBulkSchema,
  type GroupDashboardView,
  type GroupInput,
  type GroupKind,
  type GroupPerformanceView,
  type groupQuerySchema,
  type groupRecommendSchema,
  type GroupRecommendResult,
  groupUrlKey,
  type GroupView,
  type holdCreateSchema,
  type HoldKind,
  type holdResolveSchema,
  type HoldScope,
  type HoldView,
  scopeFilter,
  SOCIAL_PROTECTION_SETTINGS_KEY,
  type SocialProtectionSettings,
  zonedParts,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hiddenUserIds, MANAGEMENT } from '../users/founder-privacy.js';
import { SocialDepsService } from './social-deps.service.js';

type DestinationRow = Prisma.SocialDestinationGetPayload<object>;

/**
 * Facebook and LinkedIn group library, group recommendations, limits, publishing holds, the group
 * dashboard and results (ADR 0054). `social_account.manage` keeps the library, the limits and
 * resumes holds; `social_post.create` asks for recommendations; everyone with a social
 * permission can read.
 */
@Injectable()
export class SocialGroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly social: SocialDepsService,
  ) {}

  private canCreate(a: StaffActor) {
    return Boolean(scopeFilter(a, 'social_post.create'));
  }
  private canManage(a: StaffActor) {
    return Boolean(scopeFilter(a, 'social_account.manage'));
  }
  private reader(a: StaffActor) {
    if (!this.canCreate(a) && !this.canManage(a) && !scopeFilter(a, 'social_post.approve'))
      throw Problem.forbidden();
  }
  private manager(a: StaffActor) {
    if (!this.canManage(a)) throw Problem.forbidden();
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

  // ───────────── Library ─────────────

  private view(
    d: DestinationRow,
    stats: Map<string, { published: number; rejected: number; leads: number; last: Date | null }>,
    held: Set<string>,
  ): GroupView {
    const s = stats.get(d.id) ?? { published: 0, rejected: 0, leads: 0, last: null };
    return {
      id: d.id,
      kind: d.kind as GroupKind,
      name: d.name,
      url: d.url,
      brand: d.brand,
      notes: d.notes,
      enabled: d.enabled,
      blacklisted: d.blacklisted,
      blacklistReason: d.blacklistReason,
      categories: d.categories,
      countries: d.countries,
      languages: d.languages,
      audience: d.audience,
      promotion: d.promotion as GroupView['promotion'],
      rulesNote: d.rulesNote,
      membership: d.membership as GroupView['membership'],
      permission: d.permission as GroupView['permission'],
      activity: d.activity as GroupView['activity'],
      memberCount: d.memberCount,
      minDaysBetweenPosts: d.minDaysBetweenPosts,
      categorizedAt: d.categorizedAt?.toISOString() ?? null,
      held: held.has(d.id) || held.has(d.kind),
      stats: {
        published: s.published,
        rejected: s.rejected,
        leads: s.leads,
        lastPostedAt: s.last?.toISOString() ?? null,
      },
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
    };
  }

  private async views(actor: StaffActor, rows: DestinationRow[]): Promise<GroupView[]> {
    const [stats, holds] = await Promise.all([
      groupStats(
        this.prisma.db,
        actor.organizationId,
        rows.map((r) => r.id),
      ),
      openHolds(this.prisma.db, actor.organizationId),
    ]);
    const held = new Set([...holds.destinations.keys(), ...holds.platforms.keys()]);
    return rows.map((r) => this.view(r, stats, held));
  }

  async list(actor: StaffActor, q: z.output<typeof groupQuerySchema>): Promise<GroupView[]> {
    this.reader(actor);
    const rows = await this.prisma.db.socialDestination.findMany({
      where: {
        organizationId: actor.organizationId,
        deletedAt: null,
        kind: q.kind === 'all' ? { in: [...GROUP_KINDS] } : q.kind,
        ...(q.q
          ? {
              OR: [
                { name: { contains: q.q, mode: 'insensitive' } },
                { url: { contains: q.q, mode: 'insensitive' } },
                { notes: { contains: q.q, mode: 'insensitive' } },
              ],
            }
          : {}),
        ...(q.status === 'active' ? { enabled: true, blacklisted: false } : {}),
        ...(q.status === 'disabled' ? { enabled: false, blacklisted: false } : {}),
        ...(q.status === 'blacklisted' ? { blacklisted: true } : {}),
        ...(q.brand ? { brand: q.brand } : {}),
        ...(q.category ? { categories: { has: q.category } } : {}),
      },
      orderBy: { name: 'asc' },
      take: 2000,
    });
    return this.views(actor, rows);
  }

  private async one(actor: StaffActor, id: string): Promise<DestinationRow> {
    const d = await this.prisma.db.socialDestination.findFirst({
      where: {
        id,
        organizationId: actor.organizationId,
        deletedAt: null,
        kind: { in: [...GROUP_KINDS] },
      },
    });
    if (!d) throw Problem.notFound();
    return d;
  }

  private async duplicateOf(
    actor: StaffActor,
    key: string,
    exceptId?: string,
  ): Promise<DestinationRow | null> {
    return this.prisma.db.socialDestination.findFirst({
      where: {
        organizationId: actor.organizationId,
        urlKey: key,
        deletedAt: null,
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
    });
  }

  private data(body: GroupInput) {
    const k = groupUrlKey(body.url);
    if (!k) throw Problem.validation([{ path: 'url', message: 'Not a group address.' }]);
    return {
      kind: body.kind,
      name: body.name,
      url: k.url,
      urlKey: k.key,
      brand: body.brand,
      notes: body.notes,
      enabled: body.enabled,
      blacklisted: body.blacklisted,
      blacklistReason: body.blacklisted ? body.blacklistReason : null,
      categories: [...new Set(body.categories)],
      countries: [...new Set(body.countries)],
      languages: [...new Set(body.languages)],
      audience: body.audience,
      promotion: body.promotion,
      rulesNote: body.rulesNote,
      membership: body.membership,
      permission: body.permission,
      activity: body.activity,
      memberCount: body.memberCount,
      minDaysBetweenPosts: body.minDaysBetweenPosts,
    };
  }

  async create(actor: StaffActor, body: GroupInput): Promise<GroupView> {
    this.manager(actor);
    const data = this.data(body);
    const dup = await this.duplicateOf(actor, data.urlKey);
    if (dup) throw Problem.conflict(`This group is already in the library as "${dup.name}".`);
    const row = await this.prisma.db.$transaction(async (tx) => {
      const d = await tx.socialDestination.create({
        data: { ...data, organizationId: actor.organizationId, createdBy: actor.userId },
      });
      await this.audited(tx, actor, 'social_group_library.created', 'social_destination', d.id, {
        kind: d.kind,
        name: d.name,
      });
      return d;
    });
    const [v] = await this.views(actor, [row]);
    if (!v) throw Problem.notFound();
    return v;
  }

  async update(actor: StaffActor, id: string, body: GroupInput): Promise<GroupView> {
    this.manager(actor);
    const before = await this.one(actor, id);
    const data = this.data(body);
    const dup = await this.duplicateOf(actor, data.urlKey, id);
    if (dup) throw Problem.conflict(`This group is already in the library as "${dup.name}".`);
    const row = await this.prisma.db.$transaction(async (tx) => {
      const d = await tx.socialDestination.update({ where: { id }, data });
      await this.audited(tx, actor, 'social_group_library.updated', 'social_destination', id, {
        before: {
          name: before.name,
          url: before.url,
          enabled: before.enabled,
          blacklisted: before.blacklisted,
          promotion: before.promotion,
          permission: before.permission,
          membership: before.membership,
        },
        after: {
          name: d.name,
          url: d.url,
          enabled: d.enabled,
          blacklisted: d.blacklisted,
          promotion: d.promotion,
          permission: d.permission,
          membership: d.membership,
        },
      });
      return d;
    });
    const [v] = await this.views(actor, [row]);
    if (!v) throw Problem.notFound();
    return v;
  }

  async remove(actor: StaffActor, id: string): Promise<void> {
    this.manager(actor);
    const d = await this.one(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      // The address is released so the group can be added again later.
      await tx.socialDestination.update({
        where: { id },
        data: { deletedAt: new Date(), urlKey: null },
      });
      await this.audited(tx, actor, 'social_group_library.deleted', 'social_destination', id, {
        name: d.name,
      });
    });
  }

  /** Adds many group addresses at once; duplicates (in the paste or the library) are reported. */
  async bulkImport(
    actor: StaffActor,
    body: z.output<typeof groupBulkSchema>,
  ): Promise<GroupBulkResult> {
    this.manager(actor);
    const result: GroupBulkResult = {
      added: 0,
      duplicates: [],
      invalid: [],
      categorized: 0,
      aiNote: null,
    };
    const lines = body.text.split(/\r?\n/);
    const seen = new Map<string, string>();
    const toAdd: { kind: GroupKind; url: string; key: string; name: string }[] = [];
    lines.forEach((raw, i) => {
      const line = raw.trim();
      if (!line) return;
      const [urlPart = '', ...rest] = line.split(/[,\t;]/);
      const k = groupUrlKey(urlPart.trim());
      if (!k) {
        result.invalid.push({
          line: i + 1,
          text: line.slice(0, 200),
          reason: 'Not a Facebook or LinkedIn group address.',
        });
        return;
      }
      const earlier = seen.get(k.key);
      if (earlier) {
        result.duplicates.push({ line: i + 1, url: k.url, existing: earlier });
        return;
      }
      const name =
        rest.join(' ').trim().slice(0, 160) ||
        decodeURIComponent(k.key.slice(3)).replace(/[-_.]+/g, ' ');
      seen.set(k.key, name);
      toAdd.push({ kind: k.kind, url: k.url, key: k.key, name });
    });
    if (toAdd.length > 1000)
      throw Problem.validation([{ path: 'text', message: 'Add at most 1,000 groups at once.' }]);
    const existing = await this.prisma.db.socialDestination.findMany({
      where: {
        organizationId: actor.organizationId,
        deletedAt: null,
        urlKey: { in: toAdd.map((t) => t.key) },
      },
      select: { urlKey: true, name: true },
    });
    const inLibrary = new Map(existing.map((e) => [e.urlKey, e.name]));
    const fresh = toAdd.filter((t) => {
      const name = inLibrary.get(t.key);
      if (name) result.duplicates.push({ line: 0, url: t.url, existing: name });
      return !name;
    });
    const created = await this.prisma.db.$transaction(async (tx) => {
      const ids: string[] = [];
      for (const t of fresh) {
        const d = await tx.socialDestination.create({
          data: {
            organizationId: actor.organizationId,
            kind: t.kind,
            name: t.name,
            url: t.url,
            urlKey: t.key,
            brand: body.brand,
            categories: [...new Set(body.categories)],
            createdBy: actor.userId,
          },
        });
        ids.push(d.id);
      }
      await this.audited(
        tx,
        actor,
        'social_group_library.imported',
        'organization',
        actor.organizationId,
        { added: ids.length, duplicates: result.duplicates.length, invalid: result.invalid.length },
      );
      return ids;
    });
    result.added = created.length;
    if (body.categorize && created.length) {
      const rows = await libraryGroups(this.prisma.db, actor.organizationId, created);
      const r = await aiCategorize(this.social.deps, actor.organizationId, rows);
      result.categorized = r.updated;
      result.aiNote = r.note;
    }
    return result;
  }

  async bulkAction(
    actor: StaffActor,
    body: z.output<typeof groupBulkActionSchema>,
  ): Promise<{ changed: number; aiNote: string | null }> {
    this.manager(actor);
    const rows = await libraryGroups(this.prisma.db, actor.organizationId, body.ids);
    if (!rows.length) return { changed: 0, aiNote: null };
    if (body.action === 'categorize') {
      const r = await aiCategorize(this.social.deps, actor.organizationId, rows);
      await this.prisma.db.$transaction((tx) =>
        this.audited(
          tx,
          actor,
          'social_group_library.categorized',
          'organization',
          actor.organizationId,
          {
            groups: r.updated,
          },
        ),
      );
      return { changed: r.updated, aiNote: r.note };
    }
    const ids = rows.map((r) => r.id);
    const data: Prisma.SocialDestinationUpdateManyMutationInput =
      body.action === 'enable'
        ? { enabled: true }
        : body.action === 'disable'
          ? { enabled: false }
          : body.action === 'blacklist'
            ? { blacklisted: true, blacklistReason: body.reason }
            : body.action === 'unblacklist'
              ? { blacklisted: false, blacklistReason: null }
              : { deletedAt: new Date(), urlKey: null };
    const r = await this.prisma.db.$transaction(async (tx) => {
      const u = await tx.socialDestination.updateMany({
        where: { id: { in: ids }, organizationId: actor.organizationId },
        data,
      });
      await this.audited(
        tx,
        actor,
        `social_group_library.${body.action}`,
        'organization',
        actor.organizationId,
        { ids, reason: body.reason },
      );
      return u.count;
    });
    return { changed: r, aiNote: null };
  }

  // ───────────── Recommendations ─────────────

  async recommend(
    actor: StaffActor,
    body: z.output<typeof groupRecommendSchema>,
  ): Promise<GroupRecommendResult> {
    if (!this.canCreate(actor)) throw Problem.forbidden();
    const content = await this.prisma.db.socialContent.findFirst({
      where: { id: body.contentId, organizationId: actor.organizationId, deletedAt: null },
      include: { media: { orderBy: { position: 'asc' } } },
    });
    if (!content) throw Problem.notFound();
    const [groups, settings] = await Promise.all([
      libraryGroups(this.prisma.db, actor.organizationId),
      loadProtectionSettings(this.prisma.db, actor.organizationId),
    ]);
    const r = await rankGroups(this.social.deps, {
      content,
      groups,
      options: body.options,
      settings,
      at: new Date(),
      allowAiCalls: true,
    });
    return recommendResult(r);
  }

  // ───────────── Settings ─────────────

  async saveSettings(actor: StaffActor, body: SocialProtectionSettings): Promise<void> {
    this.manager(actor);
    if (body.qualifiedStatusIds.length) {
      const n = await this.prisma.db.clientStatus.count({
        where: {
          id: { in: body.qualifiedStatusIds },
          organizationId: actor.organizationId,
          deletedAt: null,
        },
      });
      if (n !== new Set(body.qualifiedStatusIds).size)
        throw Problem.validation([
          { path: 'qualifiedStatusIds', message: 'One of the chosen statuses is gone.' },
        ]);
    }
    const before = await loadProtectionSettings(this.prisma.db, actor.organizationId);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.appSetting.upsert({
        where: {
          organizationId_key: {
            organizationId: actor.organizationId,
            key: SOCIAL_PROTECTION_SETTINGS_KEY,
          },
        },
        create: {
          organizationId: actor.organizationId,
          key: SOCIAL_PROTECTION_SETTINGS_KEY,
          value: body,
          updatedBy: actor.userId,
        },
        update: { value: body, updatedBy: actor.userId },
      });
      await this.audited(
        tx,
        actor,
        'social_protection.settings_changed',
        'app_setting',
        actor.organizationId,
        { before, after: body },
      );
    });
  }

  // ───────────── Holds ─────────────

  private async holdViews(
    actor: StaffActor,
    rows: Prisma.SocialPublishingHoldGetPayload<object>[],
  ): Promise<HoldView[]> {
    const accountIds = rows.flatMap((r) => (r.accountId ? [r.accountId] : []));
    const destIds = rows.flatMap((r) => (r.destinationId ? [r.destinationId] : []));
    const userIds = [
      ...new Set(rows.flatMap((r) => [r.createdBy, r.resolvedBy]).filter((x): x is string => !!x)),
    ];
    const [accounts, dests, users, hidden] = await Promise.all([
      this.prisma.db.socialAccount.findMany({
        where: { id: { in: accountIds } },
        select: { id: true, name: true },
      }),
      this.prisma.db.socialDestination.findMany({
        where: { id: { in: destIds } },
        select: { id: true, name: true },
      }),
      this.prisma.db.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, displayName: true },
      }),
      hiddenUserIds(this.prisma, actor),
    ]);
    const an = new Map(accounts.map((a) => [a.id, a.name]));
    const dn = new Map(dests.map((d) => [d.id, d.name]));
    const un = new Map(
      users.map((u) => [u.id, hidden.includes(u.id) ? MANAGEMENT : u.displayName]),
    );
    const platformName: Record<string, string> = {
      facebook_group: 'Facebook groups',
      linkedin_group: 'LinkedIn groups',
    };
    return rows.map((h) => ({
      id: h.id,
      scope: h.scope as HoldScope,
      accountId: h.accountId,
      platform: h.platform,
      destinationId: h.destinationId,
      target:
        h.scope === 'account'
          ? (an.get(h.accountId ?? '') ?? '')
          : h.scope === 'platform'
            ? (platformName[h.platform ?? ''] ?? h.platform ?? '')
            : (dn.get(h.destinationId ?? '') ?? ''),
      kind: h.kind as HoldKind,
      message: h.message,
      createdAt: h.createdAt.toISOString(),
      createdBy: h.createdBy ? (un.get(h.createdBy) ?? null) : null,
      resolvedAt: h.resolvedAt?.toISOString() ?? null,
      resolvedBy: h.resolvedBy ? (un.get(h.resolvedBy) ?? null) : null,
      resolveNote: h.resolveNote,
    }));
  }

  async holds(actor: StaffActor, status: 'open' | 'all'): Promise<HoldView[]> {
    this.reader(actor);
    const rows = await this.prisma.db.socialPublishingHold.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(status === 'open' ? { resolvedAt: null } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return this.holdViews(actor, rows);
  }

  /** An administrator pauses an account, a platform's groups or one group by hand. */
  async createHold(actor: StaffActor, body: z.output<typeof holdCreateSchema>): Promise<HoldView> {
    this.manager(actor);
    if (body.accountId) {
      const a = await this.prisma.db.socialAccount.count({
        where: { id: body.accountId, organizationId: actor.organizationId },
      });
      if (!a) throw Problem.notFound();
    }
    if (body.destinationId) await this.one(actor, body.destinationId);
    const id = await this.prisma.db.$transaction(async (tx) => {
      const r = await openHold(tx, {
        organizationId: actor.organizationId,
        scope: body.scope,
        accountId: body.scope === 'account' ? body.accountId : null,
        platform: body.scope === 'platform' ? body.platform : null,
        destinationId: body.scope === 'destination' ? body.destinationId : null,
        kind: 'manual',
        message: holdText('manual', body.message),
        createdBy: actor.userId,
      });
      return r.id;
    });
    const row = await this.prisma.db.socialPublishingHold.findUniqueOrThrow({ where: { id } });
    const [v] = await this.holdViews(actor, [row]);
    if (!v) throw Problem.notFound();
    return v;
  }

  /**
   * Resumes publishing after a person confirmed the account can post again. An account must be
   * connected with a working sign-in (an expired or refused one must be connected again first).
   * Publications whose time passed while paused are not sent late in a burst: they are skipped.
   */
  async resolveHold(
    actor: StaffActor,
    id: string,
    body: z.output<typeof holdResolveSchema>,
  ): Promise<void> {
    this.manager(actor);
    const h = await this.prisma.db.socialPublishingHold.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!h) throw Problem.notFound();
    if (h.resolvedAt) throw Problem.conflict('This pause was already resumed.');
    const now = new Date();
    if (h.scope === 'account' && h.accountId) {
      const a = await this.prisma.db.socialAccount.findUnique({ where: { id: h.accountId } });
      // An Instagram account signs in with its Facebook Page's token (ADR 0057).
      const page = a?.parentId
        ? await this.prisma.db.socialAccount.findUnique({ where: { id: a.parentId } })
        : null;
      const tokenRow = a?.parentId ? page : a;
      if (!a?.enabled || !tokenRow?.enabled || !tokenRow.credentialsEnc)
        throw Problem.conflict('The account is switched off or disconnected: connect it first.');
      if (tokenRow.tokenExpiresAt && tokenRow.tokenExpiresAt <= now)
        throw Problem.conflict('The sign-in has expired: connect the account again first.');
      if (
        (h.kind === 'token_expired' || h.kind === 'permission') &&
        a.lastErrorAt &&
        a.lastErrorAt >= h.createdAt &&
        a.updatedAt <= a.lastErrorAt
      )
        throw Problem.conflict(
          'The platform refused the sign-in or permission: connect the account again in Settings → Social media first.',
        );
    }
    const settingsRow = await this.prisma.db.appSetting.findUnique({
      where: {
        organizationId_key: { organizationId: actor.organizationId, key: 'social.publishing' },
      },
    });
    const catchUp =
      ((settingsRow?.value as { catchUpMinutes?: number } | null)?.catchUpMinutes ?? 60) * 60_000;
    const stale = new Date(now.getTime() - catchUp);
    await this.prisma.db.$transaction(async (tx) => {
      const done = await tx.socialPublishingHold.updateMany({
        where: { id, resolvedAt: null },
        data: { resolvedAt: now, resolvedBy: actor.userId, resolveNote: body.note },
      });
      if (!done.count) throw Problem.conflict('This pause was already resumed.');
      let skipped: number;
      if (h.scope === 'account' && h.accountId) {
        const r = await tx.socialPostTarget.updateMany({
          where: {
            accountId: h.accountId,
            status: 'pending',
            post: { scheduledFor: { lt: stale } },
          },
          data: {
            status: 'skipped',
            error: 'Not sent: publishing on the account was paused at the time.',
          },
        });
        skipped = r.count;
        await tx.socialAccount.update({
          where: { id: h.accountId },
          data: { lastError: null, lastErrorAt: null },
        });
      } else {
        const scope =
          h.scope === 'platform'
            ? { kind: h.platform ?? '' }
            : { destinationId: h.destinationId ?? '' };
        const others = await openHolds(tx, actor.organizationId);
        // Tasks stay held while another pause still covers them.
        const r1 = await tx.socialManualTask.updateMany({
          where: {
            organizationId: actor.organizationId,
            status: 'held',
            ...scope,
            dueAt: { lt: stale },
          },
          data: { status: 'skipped', note: 'Not posted: publishing there was paused at the time.' },
        });
        skipped = r1.count;
        const waiting = await tx.socialManualTask.findMany({
          where: { organizationId: actor.organizationId, status: 'held', ...scope },
          select: { id: true, kind: true, destinationId: true },
        });
        const release = waiting
          .filter(
            (t) => !others.platforms.has(t.kind) && !others.destinations.has(t.destinationId ?? ''),
          )
          .map((t) => t.id);
        if (release.length)
          await tx.socialManualTask.updateMany({
            where: { id: { in: release } },
            data: { status: 'pending' },
          });
      }
      await this.audited(tx, actor, 'social_hold.resolved', 'social_publishing_hold', id, {
        scope: h.scope,
        kind: h.kind,
        note: body.note,
        skipped,
      });
    });
  }

  /**
   * After a person reports a group task: a moderator rejection pauses that group; a warning or
   * restriction pauses the platform's groups; too many problems in 24 hours do the same.
   */
  async afterTaskReport(
    tx: Prisma.TransactionClient,
    actor: StaffActor,
    task: { id: string; kind: string; destinationId: string | null; destinationName: string },
    status: string,
    problem: 'warning' | 'restriction' | null,
  ): Promise<void> {
    if (task.kind !== 'facebook_group' && task.kind !== 'linkedin_group') return;
    const org = actor.organizationId;
    if (problem)
      await openHold(tx, {
        organizationId: org,
        scope: 'platform',
        platform: task.kind,
        kind: problem,
        message: holdText(problem, `Reported on the post in ${task.destinationName}.`),
        createdBy: actor.userId,
      });
    if (status === 'rejected' && task.destinationId)
      await openHold(tx, {
        organizationId: org,
        scope: 'destination',
        destinationId: task.destinationId,
        kind: 'moderator_rejection',
        message: holdText('moderator_rejection'),
        createdBy: actor.userId,
      });
    if (status === 'rejected' || problem) {
      const settings = await loadProtectionSettings(tx, org);
      const recent = await tx.socialManualTask.count({
        where: {
          organizationId: org,
          kind: task.kind,
          updatedAt: { gt: new Date(Date.now() - 86_400_000) },
          OR: [{ status: 'rejected' }, { problem: { not: null } }],
        },
      });
      if (recent >= settings.pauseAfterProblems)
        await openHold(tx, {
          organizationId: org,
          scope: 'platform',
          platform: task.kind,
          kind: 'failures',
          message: holdText(
            'failures',
            `${String(recent)} group posts were rejected or reported in 24 hours.`,
          ),
          createdBy: actor.userId,
        });
    }
  }

  // ───────────── Dashboard ─────────────

  async dashboard(actor: StaffActor): Promise<GroupDashboardView> {
    this.reader(actor);
    const org = actor.organizationId;
    const db = this.prisma.db;
    const now = new Date();
    const month = new Date(now.getTime() - 30 * 86_400_000);
    const kinds = [...GROUP_KINDS];
    const [
      settings,
      groupRows,
      schedules,
      scheduled,
      pendingManual,
      held,
      finished,
      next,
      holdRows,
      windowRows,
    ] = await Promise.all([
      loadProtectionSettings(db, org),
      db.socialDestination.groupBy({
        by: ['kind', 'enabled', 'blacklisted'],
        where: { organizationId: org, deletedAt: null, kind: { in: kinds } },
        _count: { _all: true },
      }),
      db.socialSchedule.findMany({
        where: { organizationId: org, status: { in: ['active', 'paused', 'awaiting_approval'] } },
        include: { content: { select: { title: true } } },
        orderBy: { nextRunAt: 'asc' },
        take: 300,
      }),
      db.socialManualTask.count({
        where: { organizationId: org, kind: { in: kinds }, status: 'pending', dueAt: { gt: now } },
      }),
      db.socialManualTask.count({
        where: { organizationId: org, kind: { in: kinds }, status: 'pending', dueAt: { lte: now } },
      }),
      db.socialManualTask.count({
        where: { organizationId: org, kind: { in: kinds }, status: 'held' },
      }),
      db.socialManualTask.groupBy({
        by: ['status'],
        where: {
          organizationId: org,
          kind: { in: kinds },
          status: { in: ['done', 'rejected', 'skipped'] },
          updatedAt: { gte: month },
        },
        _count: { _all: true },
      }),
      db.socialManualTask.findFirst({
        where: { organizationId: org, kind: { in: kinds }, status: 'pending', dueAt: { gt: now } },
        orderBy: { dueAt: 'asc' },
        include: { post: { select: { brief: true } } },
      }),
      db.socialPublishingHold.findMany({
        where: { organizationId: org, resolvedAt: null },
        orderBy: { createdAt: 'desc' },
      }),
      db.socialManualTask.findMany({
        where: {
          organizationId: org,
          kind: { in: kinds },
          status: { in: ['pending', 'done', 'held'] },
          dueAt: {
            gt: new Date(now.getTime() - 2 * 86_400_000),
            lt: new Date(now.getTime() + 86_400_000),
          },
        },
        select: { kind: true, status: true, dueAt: true, doneAt: true },
      }),
    ]);
    const groups = Object.fromEntries(
      kinds.map((k) => [k, { total: 0, active: 0, disabled: 0, blacklisted: 0 }]),
    ) as GroupDashboardView['groups'];
    for (const g of groupRows) {
      const row = groups[g.kind as GroupKind];
      row.total += g._count._all;
      if (g.blacklisted) row.blacklisted += g._count._all;
      else if (g.enabled) row.active += g._count._all;
      else row.disabled += g._count._all;
    }
    const groupIds = new Set(
      (
        await db.socialDestination.findMany({
          where: { organizationId: org, kind: { in: kinds }, deletedAt: null },
          select: { id: true },
        })
      ).map((d) => d.id),
    );
    const campaigns = schedules
      .map((s) => ({
        scheduleId: s.id,
        name: s.name ?? s.content.title,
        status: s.status,
        groups: s.destinationIds.filter((d) => groupIds.has(d)).length,
        nextRunAt: s.nextRunAt?.toISOString() ?? null,
      }))
      .filter((c) => c.groups > 0)
      .slice(0, 20);
    const count = (st: string) => finished.find((f) => f.status === st)?._count._all ?? 0;
    const limit = settings.groupLimits?.maxPer24h ?? null;
    const capacity = kinds.map((kind) => {
      const used = windowRows.filter(
        (r) =>
          r.kind === kind &&
          r.status === 'done' &&
          (r.doneAt ?? r.dueAt).getTime() > now.getTime() - 86_400_000,
      ).length;
      const planned = windowRows.filter(
        (r) => r.kind === kind && r.status !== 'done' && r.dueAt.getTime() >= now.getTime(),
      ).length;
      return {
        kind,
        limit,
        usedLast24h: used,
        plannedNext24h: planned,
        remainingNext24h: limit === null ? null : Math.max(0, limit - planned),
      };
    });
    return {
      configured: settings.groupLimits !== null,
      limits: settings.groupLimits,
      groups,
      campaigns,
      tasks: {
        scheduled,
        pendingManual,
        held,
        published: count('done'),
        rejected: count('rejected'),
        skipped: count('skipped'),
      },
      capacity,
      next: next
        ? {
            taskId: next.id,
            at: next.dueAt.toISOString(),
            group: next.destinationName,
            title: next.post.brief,
          }
        : null,
      holds: await this.holdViews(actor, holdRows),
    };
  }

  // ───────────── Results ─────────────

  async performance(actor: StaffActor): Promise<GroupPerformanceView> {
    this.reader(actor);
    const org = actor.organizationId;
    const db = this.prisma.db;
    const days = 90;
    const since = new Date(Date.now() - days * 86_400_000);
    const kinds = [...GROUP_KINDS];
    const [settings, routing, orgRow, tasks, leads] = await Promise.all([
      loadProtectionSettings(db, org),
      db.appSetting.findUnique({
        where: { organizationId_key: { organizationId: org, key: 'lead_routing.settings' } },
      }),
      db.organization.findUniqueOrThrow({ where: { id: org }, select: { timezone: true } }),
      db.socialManualTask.findMany({
        where: {
          organizationId: org,
          kind: { in: kinds },
          status: { in: ['done', 'rejected'] },
          updatedAt: { gte: since },
        },
        select: {
          id: true,
          kind: true,
          status: true,
          destinationId: true,
          destinationName: true,
          doneAt: true,
          post: {
            select: {
              scheduleId: true,
              brief: true,
              content: { select: { category: true } },
              schedule: { select: { name: true } },
            },
          },
        },
      }),
      db.socialGroupLead.findMany({
        where: { organizationId: org, createdAt: { gte: since } },
        select: { taskId: true, leadIntakeId: true },
      }),
    ]);
    const intakes = leads.length
      ? await db.leadIntake.findMany({
          where: { id: { in: leads.map((l) => l.leadIntakeId) } },
          select: { id: true, status: true, contactId: true },
        })
      : [];
    const qualifiedSet = new Set(settings.qualifiedStatusIds);
    const contacts = qualifiedSet.size
      ? await db.contact.findMany({
          where: {
            id: { in: intakes.flatMap((i) => (i.contactId ? [i.contactId] : [])) },
          },
          select: { id: true, statusId: true },
        })
      : [];
    const contactStatus = new Map(contacts.map((c) => [c.id, c.statusId]));
    const intakeById = new Map(intakes.map((i) => [i.id, i]));
    const leadsByTask = new Map<string, { leads: number; qualified: number }>();
    for (const l of leads) {
      const i = intakeById.get(l.leadIntakeId);
      if (!i || i.status === 'duplicate') continue;
      const row = leadsByTask.get(l.taskId) ?? { leads: 0, qualified: 0 };
      row.leads++;
      const st = i.contactId ? contactStatus.get(i.contactId) : null;
      if (st && qualifiedSet.has(st)) row.qualified++;
      leadsByTask.set(l.taskId, row);
    }
    const byGroup = new Map<string, GroupPerformanceView['groups'][number]>();
    const byCategory = new Map<string, { published: number; leads: number }>();
    const byCampaign = new Map<string, { name: string; published: number; leads: number }>();
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, published: 0, leads: 0 }));
    for (const t of tasks) {
      const key = t.destinationId ?? t.destinationName;
      const g = byGroup.get(key) ?? {
        destinationId: t.destinationId ?? '',
        name: t.destinationName,
        kind: t.kind as GroupKind,
        published: 0,
        rejected: 0,
        leads: 0,
        qualified: 0,
        conversion: null,
      };
      const l = leadsByTask.get(t.id) ?? { leads: 0, qualified: 0 };
      if (t.status === 'rejected') g.rejected++;
      else {
        g.published++;
        const cat = t.post.content?.category ?? '—';
        const c = byCategory.get(cat) ?? { published: 0, leads: 0 };
        c.published++;
        c.leads += l.leads;
        byCategory.set(cat, c);
        if (t.post.scheduleId) {
          const s = byCampaign.get(t.post.scheduleId) ?? {
            name: t.post.schedule?.name ?? t.post.brief,
            published: 0,
            leads: 0,
          };
          s.published++;
          s.leads += l.leads;
          byCampaign.set(t.post.scheduleId, s);
        }
        if (t.doneAt) {
          const h = hours[zonedParts(t.doneAt, orgRow.timezone).hour];
          if (h) {
            h.published++;
            h.leads += l.leads;
          }
        }
      }
      g.leads += l.leads;
      g.qualified += l.qualified;
      byGroup.set(key, g);
    }
    const groups = [...byGroup.values()]
      .map((g) => ({
        ...g,
        conversion: g.published ? Math.round((g.leads / g.published) * 100) : null,
      }))
      .sort((a, b) => b.leads - a.leads || (b.conversion ?? 0) - (a.conversion ?? 0))
      .slice(0, 50);
    return {
      days,
      qualifiedConfigured: qualifiedSet.size > 0,
      leadAutomationOn: Boolean((routing?.value as { enabled?: boolean } | null)?.enabled),
      groups,
      categories: [...byCategory]
        .map(([category, v]) => ({ category, ...v }))
        .sort((a, b) => b.leads - a.leads || b.published - a.published),
      campaigns: [...byCampaign]
        .map(([scheduleId, v]) => ({ scheduleId, ...v }))
        .sort((a, b) => b.leads - a.leads || b.published - a.published)
        .slice(0, 20),
      hours,
    };
  }
}
