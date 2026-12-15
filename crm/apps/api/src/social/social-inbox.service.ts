import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import { replyBlocked, replyNote, sendReply, SocialApiError } from '@flydesk/social';
import {
  scopeFilter,
  type SocialMessageView,
  type socialThreadQuerySchema,
  type SocialThreadDetail,
  type SocialThreadView,
  type StaffOption,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MANAGEMENT, hiddenUserIds, visibleUsers } from '../users/founder-privacy.js';
import { SocialDepsService } from './social-deps.service.js';

const include = {
  account: { select: { id: true, platform: true, name: true } },
} as const;
type ThreadRow = Prisma.SocialThreadGetPayload<{ include: typeof include }>;

/**
 * The social inbox (ADR 0047): DMs and comments from every connected account in one list.
 * Managers (`social_inbox.*` at scope all) see everything and hand threads to one or more
 * consultants; a consultant sees and answers only the threads they were given.
 */
@Injectable()
export class SocialInboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly social: SocialDepsService,
  ) {}

  private seesAll(actor: StaffActor): boolean {
    return scopeFilter(actor, 'social_inbox.read')?.kind === 'all';
  }

  /** Threads the actor may open. */
  private visible(actor: StaffActor): Prisma.SocialThreadWhereInput {
    if (!scopeFilter(actor, 'social_inbox.read')) throw Problem.forbidden();
    return this.seesAll(actor)
      ? { organizationId: actor.organizationId }
      : { organizationId: actor.organizationId, assigneeIds: { has: actor.userId } };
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

  private view(t: ThreadRow, names: Map<string, string>): SocialThreadView {
    return {
      id: t.id,
      kind: t.kind === 'comment' ? 'comment' : 'dm',
      platform: t.account.platform,
      accountId: t.account.id,
      accountName: t.account.name,
      participantName: t.participantName,
      participantHandle: t.participantHandle,
      postUrl: t.postUrl,
      postPreview: t.postPreview,
      status: t.status === 'resolved' ? 'resolved' : 'open',
      assignees: t.assigneeIds.map((id) => ({ id, name: names.get(id) ?? '' })),
      lastMessageAt: t.lastMessageAt?.toISOString() ?? null,
      lastPreview: t.lastPreview,
      lastDirection:
        t.lastDirection === 'inbound' || t.lastDirection === 'outbound' ? t.lastDirection : null,
      unreadCount: t.unreadCount,
    };
  }

  async list(
    actor: StaffActor,
    q: z.output<typeof socialThreadQuerySchema>,
  ): Promise<SocialThreadView[]> {
    const where: Prisma.SocialThreadWhereInput = {
      ...this.visible(actor),
      status: q.status,
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.platform ? { account: { platform: q.platform } } : {}),
      ...(q.view === 'mine' ? { assigneeIds: { has: actor.userId } } : {}),
      ...(q.view === 'unassigned' ? { assigneeIds: { isEmpty: true } } : {}),
      ...(q.q
        ? {
            OR: [
              { participantName: { contains: q.q, mode: 'insensitive' } },
              { participantHandle: { contains: q.q, mode: 'insensitive' } },
              { lastPreview: { contains: q.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const rows = await this.prisma.db.socialThread.findMany({
      where,
      include,
      orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }],
      take: 200,
    });
    const names = await this.names(actor, [...new Set(rows.flatMap((r) => r.assigneeIds))]);
    return rows.map((r) => this.view(r, names));
  }

  private async thread(actor: StaffActor, id: string): Promise<ThreadRow> {
    const t = await this.prisma.db.socialThread.findFirst({
      where: { id, ...this.visible(actor) },
      include,
    });
    if (!t) throw Problem.notFound();
    return t;
  }

  /** Opens a thread: its messages, newest last; opening marks it read. */
  async detail(actor: StaffActor, id: string): Promise<SocialThreadDetail> {
    const t = await this.thread(actor, id);
    const messages = await this.prisma.db.socialMessage.findMany({
      where: { threadId: id },
      orderBy: { sentAt: 'asc' },
      take: 500,
    });
    if (t.unreadCount)
      await this.prisma.db.socialThread.update({ where: { id }, data: { unreadCount: 0 } });
    const names = await this.names(actor, [
      ...new Set([
        ...t.assigneeIds,
        ...messages.map((m) => m.sentByUserId).filter((x): x is string => Boolean(x)),
      ]),
    ]);
    const canReply = Boolean(scopeFilter(actor, 'social_inbox.reply'));
    return {
      thread: this.view({ ...t, unreadCount: 0 }, names),
      messages: messages.map((m): SocialMessageView => ({
        id: m.id,
        direction: m.direction === 'outbound' ? 'outbound' : 'inbound',
        authorName: m.authorName,
        text: m.text,
        media: Array.isArray(m.media) ? (m.media as { type: string; url: string }[]) : [],
        sentBy: m.sentByUserId ? (names.get(m.sentByUserId) ?? null) : null,
        status: (['received', 'sending', 'sent', 'failed'] as const).includes(
          m.status as SocialMessageView['status'],
        )
          ? (m.status as SocialMessageView['status'])
          : 'sent',
        error: m.error,
        sentAt: m.sentAt.toISOString(),
      })),
      replyBlocked: replyBlocked(t.account.platform, t),
      replyNote: replyNote(t.account.platform, t),
      can: {
        reply: canReply,
        assign: Boolean(scopeFilter(actor, 'social_inbox.assign')),
      },
    };
  }

  async reply(actor: StaffActor, id: string, text: string): Promise<SocialThreadDetail> {
    if (!scopeFilter(actor, 'social_inbox.reply')) throw Problem.forbidden();
    const t = await this.thread(actor, id);
    let r;
    try {
      r = await sendReply(this.social.deps, t.id, actor.userId, actor.displayName, text);
    } catch (e) {
      if (e instanceof SocialApiError)
        throw Problem.validation([{ path: 'text', message: e.message }]);
      throw e;
    }
    await this.audit.record({
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: 'social_inbox.replied',
      entityType: 'social_thread',
      entityId: t.id,
      outcome: r.ok ? 'success' : 'failure',
      metadata: { platform: t.account.platform, kind: t.kind, error: r.error },
    });
    return this.detail(actor, id);
  }

  /** Gives the thread to one or more consultants (empty: back to the managers' queue). */
  async assign(actor: StaffActor, id: string, userIds: string[]): Promise<void> {
    if (scopeFilter(actor, 'social_inbox.assign')?.kind !== 'all') throw Problem.forbidden();
    const t = await this.thread(actor, id);
    const unique = [...new Set(userIds)];
    const users = await this.prisma.db.user.findMany({
      where: {
        id: { in: unique },
        organizationId: actor.organizationId,
        status: 'active',
        deletedAt: null,
        ...visibleUsers(actor),
      },
      select: { id: true },
    });
    if (users.length !== unique.length)
      throw Problem.validation([{ path: 'userIds', message: 'Choose active staff members.' }]);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialThread.update({ where: { id: t.id }, data: { assigneeIds: unique } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: 'social_inbox.assigned',
        entityType: 'social_thread',
        entityId: t.id,
        diff: { before: t.assigneeIds, after: unique },
      });
    });
  }

  async setStatus(actor: StaffActor, id: string, status: 'open' | 'resolved'): Promise<void> {
    if (!scopeFilter(actor, 'social_inbox.reply')) throw Problem.forbidden();
    const t = await this.thread(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialThread.update({ where: { id: t.id }, data: { status } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: status === 'resolved' ? 'social_inbox.resolved' : 'social_inbox.reopened',
        entityType: 'social_thread',
        entityId: t.id,
      });
    });
  }

  /** People a manager can give social threads to, with how many open ones each holds. */
  async staff(actor: StaffActor): Promise<StaffOption[]> {
    if (scopeFilter(actor, 'social_inbox.assign')?.kind !== 'all') throw Problem.forbidden();
    const users = await this.prisma.db.user.findMany({
      where: {
        organizationId: actor.organizationId,
        status: 'active',
        deletedAt: null,
        ...visibleUsers(actor),
        roles: {
          some: { role: { permissions: { some: { permissionKey: 'social_inbox.read' } } } },
        },
      },
      select: { id: true, displayName: true },
      orderBy: { displayName: 'asc' },
      take: 500,
    });
    const open = await this.prisma.db.socialThread.findMany({
      where: {
        organizationId: actor.organizationId,
        status: 'open',
        assigneeIds: { isEmpty: false },
      },
      select: { assigneeIds: true },
    });
    const load = new Map<string, number>();
    for (const t of open) for (const u of t.assigneeIds) load.set(u, (load.get(u) ?? 0) + 1);
    return users.map((u) => ({ id: u.id, name: u.displayName, openChats: load.get(u.id) ?? 0 }));
  }

  /** Unread threads the actor can see, for the menu badge. */
  async unread(actor: StaffActor): Promise<{ threads: number }> {
    const threads = await this.prisma.db.socialThread.count({
      where: { ...this.visible(actor), status: 'open', unreadCount: { gt: 0 } },
    });
    return { threads };
  }
}
