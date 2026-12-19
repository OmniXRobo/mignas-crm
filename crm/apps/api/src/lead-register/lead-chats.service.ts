import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { recordAssignment } from '@flydesk/db';
import { PrismaService } from '../prisma/prisma.service.js';
import { LeadRegisterService } from './lead-register.service.js';

const EVERY_MS = 10 * 60_000;
const BATCH = 200;

/**
 * Leads imported or typed in before a WhatsApp number was connected have no chat (ADR 0067).
 * Once the business has a number, each such lead with a mobile gets its chat on that number,
 * held by the lead's consultant, so it shows in Chats, Clients and the client board like any
 * other customer. Runs at start-up and every ten minutes; safe with several API instances (the
 * chat is unique per number and customer, and the lead is only linked while it has none).
 */
@Injectable()
export class LeadChatsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('LeadChats');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly register: LeadRegisterService,
  ) {}

  onApplicationBootstrap(): void {
    const run = () => {
      void this.attachAll().catch((e: unknown) => {
        this.log.error(`attaching lead chats failed: ${String(e)}`);
      });
    };
    setTimeout(run, 5_000).unref();
    this.timer = setInterval(run, EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Every organization's leads without a chat; returns how many chats were linked. */
  async attachAll(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const orgs = await this.prisma.db.leadIntake.findMany({
        where: {
          source: { in: ['import', 'manual'] },
          conversationId: null,
          contactId: { not: null },
        },
        distinct: ['organizationId'],
        select: { organizationId: true },
      });
      let n = 0;
      for (const o of orgs) n += await this.attach(o.organizationId);
      return n;
    } finally {
      this.running = false;
    }
  }

  /** One organization's imported and hand-typed leads without a chat. */
  async attach(organizationId: string): Promise<number> {
    // Nothing to open a chat on until the business has a WhatsApp number.
    if (!(await this.register.mainAccount(organizationId, null))?.phoneNumberId) return 0;
    // Only leads with a mobile: an email-only lead never gets a chat.
    const leads = await this.prisma.db.$queryRaw<
      { id: string; contactId: string; assigneeId: string | null; source: string }[]
    >`
      SELECT li.id, li.contact_id AS "contactId", li.assignee_id AS "assigneeId", li.source
      FROM lead_intakes li
      WHERE li.organization_id = ${organizationId}::uuid
        AND li.source IN ('import', 'manual')
        AND li.conversation_id IS NULL
        AND li.contact_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM contact_identities i
          WHERE i.contact_id = li.contact_id AND i.channel::text = 'whatsapp' AND i.wa_id IS NOT NULL
        )
      ORDER BY li.created_at
      LIMIT ${BATCH}`;
    if (!leads.length) return 0;
    const accounts = new Map<string, Awaited<ReturnType<LeadRegisterService['mainAccount']>>>();
    let linked = 0;
    for (const lead of leads) {
      const contactId = lead.contactId;
      const holder = lead.assigneeId
        ? await this.prisma.db.user.findUnique({
            where: { id: lead.assigneeId },
            select: { departmentId: true },
          })
        : null;
      const dept = holder?.departmentId ?? null;
      const key = dept ?? '';
      if (!accounts.has(key))
        accounts.set(key, await this.register.mainAccount(organizationId, dept));
      const account = accounts.get(key);
      if (!account?.phoneNumberId) continue;
      const ok = await this.prisma.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${account.phoneNumberId}))::text AS locked`;
        const found = await tx.conversation.findUnique({
          where: { channelAccountId_contactId: { channelAccountId: account.id, contactId } },
        });
        const conv =
          found ??
          (await tx.conversation.create({
            data: {
              organizationId,
              branchId: account.branchId,
              channelAccountId: account.id,
              contactId,
              departmentId: account.departmentId,
              assigneeId: lead.assigneeId,
              lastMessagePreview: lead.source === 'import' ? 'Imported lead' : 'New lead',
            },
          }));
        if (!found && lead.assigneeId)
          await recordAssignment(tx, {
            organizationId,
            conversationId: conv.id,
            from: null,
            to: lead.assigneeId,
            by: null,
            method: 'import',
          });
        const r = await tx.leadIntake.updateMany({
          where: { contactId, conversationId: null },
          data: { conversationId: conv.id },
        });
        return r.count > 0;
      });
      if (ok) linked++;
    }
    if (linked) this.log.log(`linked ${String(linked)} lead chats`);
    return linked;
  }
}
