import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  attachmentKind,
  type ExportLine,
  mediaKey,
  parseWhatsAppExport,
  previewOf,
  zonedToUtc,
} from '@flydesk/inbox';
import type { ImportChatExportResult, MessageContent } from '@flydesk/shared';
import { unzipSync } from 'fflate';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { InboxService } from './inbox.service.js';
import { MediaService } from '../media/media.service.js';

/** Unzipped size we accept (the upload itself is capped at 100 MB). */
const MAX_UNZIPPED = 300 * 1024 * 1024;
const BATCH = 500;

export interface ExportUpload {
  buffer: Buffer;
  originalname: string;
}

function digits(v: string | null | undefined): string {
  return (v ?? '').replace(/\D/g, '');
}

function same(a: string, b: string | null | undefined): boolean {
  return Boolean(b) && a.trim().toLowerCase() === (b ?? '').trim().toLowerCase();
}

function baseName(path: string): string {
  return path.split('/').pop() ?? path;
}

/**
 * Imports WhatsApp's "Export chat" file into one chat (ADR 0035), for history older than what
 * Meta copies (180 days, ADR 0034). Takes the .txt or the .zip WhatsApp makes ("Attach media").
 * Only messages older than the chat's oldest message are added, so nothing already synced appears
 * twice; importing the same file again adds nothing.
 */
@Injectable()
export class ChatExportImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly inbox: InboxService,
    private readonly media: MediaService,
  ) {}

  async import(
    actor: StaffActor,
    conversationId: string,
    file: ExportUpload,
    businessName: string | undefined,
  ): Promise<ImportChatExportResult> {
    const row = await this.inbox.load(actor, conversationId);
    if (!this.inbox.allowed(actor, 'conversation.reply', row)) throw Problem.forbidden();

    const { text, files } = this.unpack(file);
    const parsed = parseWhatsAppExport(text);
    if (!parsed.lines.length)
      throw Problem.validation([
        {
          path: 'file',
          message: 'No messages found. Choose the file from WhatsApp’s “Export chat”.',
        },
      ]);

    const me = businessName
      ? parsed.participants.find((p) => same(p, businessName))
      : this.guessMe(row, parsed.participants);
    const empty = { imported: 0, skipped: 0, files: 0, from: null, to: null };
    if (businessName && !me)
      throw Problem.validation([
        { path: 'businessName', message: 'That name is not in the file.' },
      ]);
    if (!me) return { needsSender: true, participants: parsed.participants, ...empty };

    const org = await this.prisma.db.organization.findUniqueOrThrow({
      where: { id: row.organizationId },
      select: { timezone: true },
    });
    // Everything newer than the chat's oldest message is already here (synced or sent).
    const oldest = await this.prisma.db.message.findFirst({
      where: { conversationId: row.id, OR: [{ origin: null }, { origin: { not: 'export' } }] },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true, sentAt: true },
    });
    const cutoff = oldest ? (oldest.sentAt ?? oldest.createdAt) : null;

    const account = row.channelAccount;
    const ownSender = account.onBusinessApp ? account.ownerUserId : null;
    const seen = new Map<string, number>();
    const items: {
      at: Date;
      line: ExportLine;
      externalId: string;
      out: boolean;
    }[] = [];
    let skipped = 0;
    for (const line of parsed.lines) {
      const at = zonedToUtc(line.local, org.timezone);
      if (cutoff && at >= cutoff) {
        skipped++;
        continue;
      }
      const key = [row.id, at.toISOString(), line.sender, line.text, line.attachment ?? ''].join(
        '|',
      );
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      const externalId = `export:${createHash('sha256')
        .update(`${key}|${String(n)}`)
        .digest('hex')
        .slice(0, 40)}`;
      items.push({ at, line, externalId, out: line.sender === me });
    }

    const existing = new Set(
      (
        await this.prisma.db.messageRef.findMany({
          where: {
            channelAccountId: account.id,
            externalId: { in: items.map((i) => i.externalId) },
          },
          select: { externalId: true },
        })
      ).map((r) => r.externalId),
    );
    const fresh = items.filter((i) => !existing.has(i.externalId));
    skipped += items.length - fresh.length;

    // Files first (scan and store), so a blocked file stops the import before anything is written.
    const stored = new Map<
      string,
      { key: string; size: number; kind: string; mimeType: string; id: string }
    >();
    for (const i of fresh) {
      const name = i.line.attachment;
      const bytes = name ? files.get(name) : undefined;
      if (!name || !bytes) continue;
      await this.media.scan(bytes);
      const id = randomUUID();
      const { kind, mimeType } = attachmentKind(name);
      const key = mediaKey(row.organizationId, id, i.at);
      await this.media.storage().put(key, bytes, mimeType);
      stored.set(i.externalId, { key, size: bytes.byteLength, kind, mimeType, id });
    }

    for (let start = 0; start < fresh.length; start += BATCH) {
      const chunk = fresh.slice(start, start + BATCH);
      await this.prisma.db.$transaction(
        async (tx) => {
          for (const i of chunk) {
            const file = stored.get(i.externalId);
            const content: MessageContent = file
              ? ({
                  kind: file.kind,
                  fileName: i.line.attachment ?? undefined,
                  mimeType: file.mimeType,
                  ...(i.line.text && file.kind !== 'audio' ? { caption: i.line.text } : {}),
                } as MessageContent)
              : i.line.attachment || i.line.mediaOmitted
                ? { kind: 'unsupported', providerType: 'media_omitted' }
                : { kind: 'text', body: i.line.text };
            const id = randomUUID();
            await tx.message.create({
              data: {
                id,
                createdAt: i.at,
                organizationId: row.organizationId,
                conversationId: row.id,
                direction: i.out ? 'outbound' : 'inbound',
                type: content.kind,
                externalId: i.externalId,
                status: i.out ? 'sent' : 'received',
                content: content,
                sentByUserId: i.out ? ownSender : null,
                origin: 'export',
                sentAt: i.at,
              },
            });
            await tx.messageRef.create({
              data: {
                channelAccountId: account.id,
                externalId: i.externalId,
                messageId: id,
                messageCreatedAt: i.at,
                conversationId: row.id,
              },
            });
            if (file)
              await tx.attachment.create({
                data: {
                  id: file.id,
                  organizationId: row.organizationId,
                  messageId: id,
                  messageCreatedAt: i.at,
                  conversationId: row.id,
                  kind: file.kind,
                  mimeType: file.mimeType,
                  fileName: i.line.attachment,
                  fileSize: file.size,
                  storageKey: file.key,
                  status: 'stored',
                },
              });
          }
        },
        { timeout: 60_000 },
      );
    }

    const first = fresh[0];
    const last = fresh.at(-1);
    await this.prisma.db.$transaction(async (tx) => {
      // A chat that had no messages gets its list preview from the import.
      if (!cutoff && last) {
        const content = last.line.text
          ? ({ kind: 'text', body: last.line.text } as MessageContent)
          : null;
        await tx.conversation.update({
          where: { id: row.id },
          data: {
            lastMessageAt: last.at,
            lastMessagePreview: content ? previewOf(content) : '',
            lastMessageDir: last.out ? 'outbound' : 'inbound',
            lastMessageKind: content?.kind ?? 'unsupported',
            version: { increment: 1 },
          },
        });
      }
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'conversation.export_imported',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'conversation',
        entityId: row.id,
        metadata: {
          imported: fresh.length,
          skipped,
          files: stored.size,
          fileName: file.originalname,
        },
      });
    });
    return {
      needsSender: false,
      participants: parsed.participants,
      imported: fresh.length,
      skipped,
      files: stored.size,
      from: first?.at.toISOString() ?? null,
      to: last?.at.toISOString() ?? null,
    };
  }

  /** The .txt, and the zip's other files by name. */
  private unpack(file: ExportUpload): { text: string; files: Map<string, Uint8Array> } {
    const isZip = file.buffer.length > 4 && file.buffer.readUInt32LE(0) === 0x04034b50;
    if (!isZip) return { text: file.buffer.toString('utf8'), files: new Map() };
    let entries: Record<string, Uint8Array>;
    let total = 0;
    try {
      entries = unzipSync(new Uint8Array(file.buffer), {
        filter: (f) => {
          total += f.originalSize;
          if (total > MAX_UNZIPPED) throw new Error('too large');
          return !f.name.endsWith('/') && !f.name.startsWith('__MACOSX/');
        },
      });
    } catch {
      throw Problem.validation([
        { path: 'file', message: 'This zip cannot be read, or is too large.' },
      ]);
    }
    const names = Object.keys(entries);
    const txt =
      names.find((n) => baseName(n) === '_chat.txt') ??
      names.find((n) => n.toLowerCase().endsWith('.txt'));
    if (!txt)
      throw Problem.validation([{ path: 'file', message: 'The zip has no chat text file in it.' }]);
    const files = new Map<string, Uint8Array>();
    for (const n of names) if (n !== txt) files.set(baseName(n), entries[n] as Uint8Array);
    return { text: Buffer.from(entries[txt] as Uint8Array).toString('utf8'), files };
  }

  /**
   * Our side of a two-person export: the one who is not the customer (their name, WhatsApp
   * profile name or phone digits). Null when that cannot be told for sure.
   */
  private guessMe(
    row: Awaited<ReturnType<InboxService['load']>>,
    participants: string[],
  ): string | undefined {
    if (participants.length === 1) {
      // Only one side wrote: it is us only if it is clearly not the customer.
      return undefined;
    }
    if (participants.length !== 2) return undefined;
    const ids = row.contact.identities;
    const isCustomer = (p: string) =>
      same(p, row.contact.displayName) ||
      ids.some(
        (i) =>
          same(p, i.profileName) ||
          same(p, i.username) ||
          (digits(p).length >= 7 && digits(p) === digits(i.waId ?? i.phoneE164)),
      );
    const customers = participants.filter(isCustomer);
    if (customers.length !== 1) return undefined;
    return participants.find((p) => p !== customers[0]);
  }
}
