import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import { LEAD_FIELDS_CONTEXT, LEAD_PAGE_TOKEN_CONTEXT, leadContact } from '@flydesk/inbox';
import {
  type leadFormInputSchema,
  type leadFormPatchSchema,
  type leadListQuerySchema,
  type leadPageInputSchema,
  type LeadPageView,
  type LeadSetup,
  type LeadView,
  scopeFilter,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { InboxService } from '../inbox/inbox.service.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GraphClient } from '../whatsapp/graph.client.js';

type LeadRow = Prisma.LeadGetPayload<object>;

/**
 * Meta Instant Form leads (ADR 0041). The Founder connects a Facebook Page; managers choose, per
 * form, which WhatsApp number the lead's chat opens on and which consultants share the leads.
 * Receiving and filing the leads happens in the worker (@flydesk/inbox `fileLeads`).
 */
@Injectable()
export class LeadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly graph: GraphClient,
    private readonly inbox: InboxService,
  ) {}

  private manager(actor: StaffActor): void {
    if (!scopeFilter(actor, 'conversation.assign')) throw Problem.forbidden();
  }

  async setup(actor: StaffActor): Promise<LeadSetup> {
    this.manager(actor);
    const org = actor.organizationId;
    const [pages, forms, numbers] = await Promise.all([
      this.prisma.db.leadPage.findMany({
        where: { organizationId: org },
        orderBy: { name: 'asc' },
      }),
      this.prisma.db.leadForm.findMany({
        where: { organizationId: org },
        include: { page: true },
        orderBy: [{ lastLeadAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      }),
      this.prisma.db.channelAccount.findMany({
        where: { organizationId: org, kind: 'wa_number', onBusinessApp: false },
        select: { id: true, name: true, displayPhone: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    return {
      pages: pages.map(pageView),
      forms: forms.map((f) => ({
        id: f.id,
        leadPageId: f.leadPageId,
        pageName: f.page.name,
        formId: f.formId,
        name: f.name,
        channelAccountId: f.channelAccountId,
        userIds: f.assignUserIds,
        leadCount: f.leadCount,
        lastLeadAt: f.lastLeadAt?.toISOString() ?? null,
      })),
      numbers,
      can: { connectPages: scopeFilter(actor, 'integration.manage') !== null },
    };
  }

  /**
   * Connects a Page: checks the token reads the Page (`GET /{page_id}`), then subscribes the app
   * to its `leadgen` field (`POST /{page_id}/subscribed_apps?subscribed_fields=leadgen`), plus
   * the social inbox's fields when the Page is connected there too.
   */
  async connectPage(
    actor: StaffActor,
    input: z.output<typeof leadPageInputSchema>,
  ): Promise<LeadPageView> {
    if (!scopeFilter(actor, 'integration.manage')) throw Problem.forbidden();
    const page = await this.graph.call<{ id?: string; name?: string }>(
      'GET',
      `${input.pageId}?fields=id,name`,
      input.accessToken,
    );
    if (!page.ok)
      throw Problem.validation([
        { path: 'accessToken', message: `Meta said: ${page.error.message}` },
      ]);
    // The list replaces the Page's fields for our app, so a Page that is also in the social
    // inbox keeps its messages and comments (otherwise connecting lead forms silences the inbox).
    const social = await this.prisma.db.socialAccount.count({
      where: {
        organizationId: actor.organizationId,
        platform: 'facebook',
        externalId: input.pageId,
        enabled: true,
      },
    });
    const fields = [...(social ? ['messages', 'message_echoes', 'feed'] : []), 'leadgen'];
    const sub = await this.graph.call<{ success?: boolean | string }>(
      'POST',
      `${input.pageId}/subscribed_apps?subscribed_fields=${fields.join(',')}`,
      input.accessToken,
    );
    if (!sub.ok)
      throw Problem.validation([
        { path: 'accessToken', message: `Meta said: ${sub.error.message}` },
      ]);
    const name = page.data.name?.trim() || `Page ${input.pageId}`;
    const tokenEnc = this.crypto.encrypt(input.accessToken, LEAD_PAGE_TOKEN_CONTEXT);
    const row = await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.leadPage.upsert({
        where: {
          organizationId_pageId: { organizationId: actor.organizationId, pageId: input.pageId },
        },
        create: {
          organizationId: actor.organizationId,
          pageId: input.pageId,
          name,
          accessTokenEnc: tokenEnc,
          subscribedAt: new Date(),
          createdBy: actor.userId,
        },
        update: { name, accessTokenEnc: tokenEnc, enabled: true, subscribedAt: new Date() },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'lead.page_connected',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'lead_page',
        entityId: r.id,
        metadata: { pageId: input.pageId, name },
      });
      return r;
    });
    return pageView(row);
  }

  /** Stops taking leads from a Page and forgets its token (the leads already in stay). */
  async disconnectPage(actor: StaffActor, id: string): Promise<void> {
    if (!scopeFilter(actor, 'integration.manage')) throw Problem.forbidden();
    const page = await this.prisma.db.leadPage.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!page) throw Problem.notFound();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.leadPage.update({
        where: { id },
        data: { enabled: false, accessTokenEnc: null },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'lead.page_disconnected',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'lead_page',
        entityId: id,
        metadata: { pageId: page.pageId },
      });
    });
  }

  /** Adds a form before its first lead, so its consultants can be chosen in advance. */
  async addForm(actor: StaffActor, input: z.output<typeof leadFormInputSchema>): Promise<void> {
    this.manager(actor);
    const page = await this.prisma.db.leadPage.findFirst({
      where: { id: input.leadPageId, organizationId: actor.organizationId },
    });
    if (!page) throw Problem.notFound();
    await this.prisma.db.$transaction(async (tx) => {
      const exists = await tx.leadForm.findUnique({
        where: {
          organizationId_formId: { organizationId: actor.organizationId, formId: input.formId },
        },
      });
      if (exists)
        throw Problem.validation([{ path: 'formId', message: 'This form is already listed.' }]);
      const f = await tx.leadForm.create({
        data: {
          organizationId: actor.organizationId,
          leadPageId: page.id,
          formId: input.formId,
          name: input.name ?? null,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'lead.form_added',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'lead_form',
        entityId: f.id,
        metadata: { formId: input.formId, name: input.name ?? null },
      });
    });
  }

  async updateForm(
    actor: StaffActor,
    id: string,
    input: z.output<typeof leadFormPatchSchema>,
  ): Promise<void> {
    this.manager(actor);
    const form = await this.prisma.db.leadForm.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!form) throw Problem.notFound();
    if (input.channelAccountId) {
      const number = await this.prisma.db.channelAccount.findFirst({
        where: {
          id: input.channelAccountId,
          organizationId: actor.organizationId,
          onBusinessApp: false,
        },
      });
      if (!number)
        throw Problem.validation([{ path: 'channelAccountId', message: 'Choose a number.' }]);
    }
    await this.prisma.db.$transaction(async (tx) => {
      await tx.leadForm.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.channelAccountId !== undefined
            ? { channelAccountId: input.channelAccountId }
            : {}),
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'lead.form_changed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'lead_form',
        entityId: id,
        diff: {
          ...(input.name !== undefined ? { name: { from: form.name, to: input.name } } : {}),
          ...(input.channelAccountId !== undefined
            ? { channelAccountId: { from: form.channelAccountId, to: input.channelAccountId } }
            : {}),
        },
      });
    });
  }

  /** The consultants a form's leads are shared among (fewest open chats first). */
  async setFormPeople(
    actor: StaffActor,
    id: string,
    userIds: string[],
  ): Promise<{ userIds: string[] }> {
    this.manager(actor);
    const form = await this.prisma.db.leadForm.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!form) throw Problem.notFound();
    const unique = [...new Set(userIds)];
    const ok = unique.length
      ? await this.prisma.db.user.findMany({
          where: {
            id: { in: unique },
            organizationId: actor.organizationId,
            status: 'active',
            deletedAt: null,
            roles: { none: { role: { level: 0 } } },
          },
          select: { id: true },
        })
      : [];
    if (ok.length !== unique.length)
      throw Problem.validation([{ path: 'userIds', message: 'Choose active staff only.' }]);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.leadForm.update({ where: { id }, data: { assignUserIds: unique } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'lead.form_people_changed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'lead_form',
        entityId: id,
        diff: { userIds: { from: form.assignUserIds, to: unique } },
      });
    });
    return { userIds: unique };
  }

  /** Recent leads, newest first (managers). */
  async list(actor: StaffActor, q: z.output<typeof leadListQuerySchema>): Promise<LeadView[]> {
    this.manager(actor);
    const rows = await this.prisma.db.lead.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(q.formId ? { formId: q.formId } : {}),
        ...(q.before ? { submittedAt: { lt: new Date(q.before) } } : {}),
      },
      orderBy: { submittedAt: 'desc' },
      take: 50,
    });
    return this.views(actor, rows);
  }

  /** The leads behind a chat, for its contact panel (anyone who may read the chat). */
  async forConversation(actor: StaffActor, conversationId: string): Promise<LeadView[]> {
    const row = await this.inbox.load(actor, conversationId);
    if (!this.inbox.allowed(actor, 'conversation.read', row)) throw Problem.notFound();
    const rows = await this.prisma.db.lead.findMany({
      where: { organizationId: actor.organizationId, conversationId },
      orderBy: { submittedAt: 'desc' },
      take: 20,
    });
    return this.views(actor, rows);
  }

  private async views(actor: StaffActor, rows: LeadRow[]): Promise<LeadView[]> {
    const formIds = [...new Set(rows.map((r) => r.formId))];
    const userIds = [...new Set(rows.flatMap((r) => (r.assigneeId ? [r.assigneeId] : [])))];
    const [forms, users] = await Promise.all([
      this.prisma.db.leadForm.findMany({
        where: { organizationId: actor.organizationId, formId: { in: formIds } },
        select: { formId: true, name: true },
      }),
      this.prisma.db.user.findMany({
        where: { id: { in: userIds } },
        select: {
          id: true,
          displayName: true,
          roles: { select: { role: { select: { level: true } } } },
        },
      }),
    ]);
    const formName = new Map(forms.map((f) => [f.formId, f.name]));
    const userName = new Map(
      users.map((u) => [
        u.id,
        // The hidden Founder (ADR 0015) shows as Management to everyone else.
        u.roles.some((r) => r.role.level === 0) && u.id !== actor.userId ? null : u.displayName,
      ]),
    );
    return rows.map((r) => {
      const answers = r.fieldsEnc
        ? (JSON.parse(this.crypto.decrypt(r.fieldsEnc, LEAD_FIELDS_CONTEXT)) as LeadView['answers'])
        : [];
      const who = leadContact(answers);
      const name = r.assigneeId ? userName.get(r.assigneeId) : undefined;
      return {
        id: r.id,
        formId: r.formId,
        formName: formName.get(r.formId) ?? null,
        submittedAt: r.submittedAt.toISOString(),
        status: r.status === 'filed' || r.status === 'failed' ? r.status : 'pending',
        note: r.lastError,
        name: who.name,
        phone: who.phone,
        email: who.email,
        answers,
        conversationId: r.conversationId,
        assignee: r.assigneeId && name ? { id: r.assigneeId, name } : null,
        heldByManagement: Boolean(r.assigneeId && name === null),
      };
    });
  }
}

function pageView(p: {
  id: string;
  pageId: string;
  name: string;
  enabled: boolean;
  subscribedAt: Date | null;
}): LeadPageView {
  return {
    id: p.id,
    pageId: p.pageId,
    name: p.name,
    enabled: p.enabled,
    subscribedAt: p.subscribedAt?.toISOString() ?? null,
  };
}
