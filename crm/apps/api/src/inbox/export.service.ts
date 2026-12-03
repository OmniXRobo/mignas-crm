import { Injectable } from '@nestjs/common';
import type { MessageContent } from '@flydesk/shared';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { InboxService } from './inbox.service.js';

const BATCH = 2000;

/** One line of text for a message; photos, videos, voice notes and documents are left out (item 15). */
export function exportLine(c: MessageContent): string | null {
  const withCaption = (what: string, caption?: string) =>
    caption ? `<${what} omitted> ${caption}` : `<${what} omitted>`;
  switch (c.kind) {
    case 'text':
      return c.body;
    case 'image':
      return withCaption('photo', c.caption);
    case 'video':
      return withCaption('video', c.caption);
    case 'audio':
      return c.voice ? '<voice message omitted>' : '<audio omitted>';
    case 'document':
      return withCaption('document', c.caption);
    case 'sticker':
      return '<sticker omitted>';
    case 'location':
      return `Location: ${[c.name, c.address].filter(Boolean).join(', ') || 'shared'} (${String(c.latitude)}, ${String(c.longitude)})`;
    case 'contacts':
      return `Contact card: ${c.contacts.map((x) => [x.name, ...x.phones].join(' ')).join('; ')}`;
    case 'reply':
      return c.title;
    case 'template':
      return [c.header, c.body ?? `Template "${c.name}"`, c.footer].filter(Boolean).join('\n');
    case 'system':
      return `[${c.body}]`;
    case 'call': {
      const who = c.direction === 'inbound' ? 'Incoming' : 'Outgoing';
      const len = c.durationSec
        ? `, ${String(Math.floor(c.durationSec / 60))}:${String(c.durationSec % 60).padStart(2, '0')}`
        : '';
      return `[${who} WhatsApp call: ${c.outcome}${len}]`;
    }
    case 'products':
      return [
        c.header,
        c.body,
        ...c.items.map(
          (i) => `Product: ${[i.name ?? i.retailerId, i.price].filter(Boolean).join(' · ')}`,
        ),
        c.footer,
      ]
        .filter(Boolean)
        .join('\n');
    case 'catalog':
      return [c.body, '[Catalogue]', c.footer].filter(Boolean).join('\n');
    case 'order':
      return [
        `Order: ${c.items.map((i) => `${String(i.quantity)} × ${i.retailerId}${i.itemPrice !== undefined ? ` (${String(i.itemPrice)}${i.currency ? ` ${i.currency}` : ''})` : ''}`).join(', ')}`,
        c.text,
      ]
        .filter(Boolean)
        .join('\n');
    case 'reaction':
      return null;
    case 'unsupported':
      return '<message not supported>';
  }
}

/**
 * Every chat with one client, as plain text (item 15): all of the client's WhatsApp numbers the
 * staff member may export, oldest message first, no files.
 */
@Injectable()
export class ChatExportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inbox: InboxService,
    private readonly audit: AuditService,
  ) {}

  async export(
    actor: StaffActor,
    conversationId: string,
    timeZone: string,
  ): Promise<{ fileName: string; text: string }> {
    const first = await this.inbox.load(actor, conversationId);
    if (!this.inbox.allowed(actor, 'conversation.export', first)) throw Problem.forbidden();
    const tz = validTimeZone(timeZone) ? timeZone : 'Asia/Dubai';
    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const chats = await this.prisma.db.conversation.findMany({
      where: {
        AND: [{ contactId: first.contactId }, this.inbox.where(actor, 'conversation.export')],
      },
      include: { channelAccount: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const contact = first.contact;
    const phone = contact.identities.find((i) => i.channel === 'whatsapp')?.phoneE164 ?? null;
    const out: string[] = [
      `Chats with ${contact.displayName}${phone ? ` (${phone})` : ''}`,
      `Exported ${fmt.format(new Date())} (${tz}) by ${actor.displayName}`,
      'Photos, videos, voice messages and documents are not included.',
    ];
    let count = 0;
    for (const chat of chats) {
      out.push('', `===== ${chat.channelAccount.name} =====`);
      let after: { createdAt: Date; id: string } | null = null;
      for (;;) {
        const rows: {
          id: string;
          createdAt: Date;
          sentAt: Date | null;
          direction: 'inbound' | 'outbound';
          content: unknown;
          sentByUserId: string | null;
        }[] = await this.prisma.db.message.findMany({
          where: {
            conversationId: chat.id,
            type: { not: 'reaction' },
            ...(after
              ? {
                  OR: [
                    { createdAt: { gt: after.createdAt } },
                    { createdAt: after.createdAt, id: { gt: after.id } },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: BATCH,
          select: {
            id: true,
            createdAt: true,
            sentAt: true,
            direction: true,
            content: true,
            sentByUserId: true,
          },
        });
        if (!rows.length) break;
        const names = await this.inbox.names(
          actor,
          rows.map((r) => r.sentByUserId),
        );
        for (const m of rows) {
          const line = exportLine(m.content as MessageContent);
          if (line === null) continue;
          const who =
            m.direction === 'inbound'
              ? contact.displayName
              : m.sentByUserId
                ? (names.get(m.sentByUserId) ?? 'Management')
                : chat.channelAccount.name;
          out.push(`${fmt.format(m.sentAt ?? m.createdAt)} - ${who}: ${line}`);
          count++;
        }
        const last = rows.at(-1);
        if (!last || rows.length < BATCH) break;
        after = { createdAt: last.createdAt, id: last.id };
      }
    }
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'conversation.exported',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'contact',
      entityId: contact.id,
      metadata: { conversations: chats.length, messages: count },
    });
    const safe = contact.displayName.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'client';
    return { fileName: `Chats with ${safe}.txt`, text: out.join('\n') + '\n' };
  }
}

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz.length <= 64;
  } catch {
    return false;
  }
}
