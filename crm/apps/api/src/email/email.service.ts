import { Inject, Injectable } from '@nestjs/common';
import {
  MAIL_ATTACHMENTS_MAX_BYTES,
  MAIL_FOLDERS,
  MAIL_PAGE_SIZE,
  type MailAddress,
  type MailAttachmentView,
  type MailboxConnectInput,
  type MailboxStatus,
  type MailFolder,
  type MailFolderView,
  type MailList,
  type MailListQuery,
  type MailMessageView,
  type MailRef,
  type MailSendInput,
  type MailSendResult,
  type MailServerInput,
  type MailServerSettings,
  type MailServerView,
  type MailSummary,
  type MyMailboxView,
  SIGNATURE_IMAGE_MAX_BYTES,
  SIGNATURE_IMAGE_MAX_SIDE,
  SIGNATURE_IMAGE_MIN_SIDE,
} from '@flydesk/shared';
import type {
  FetchMessageObject,
  ImapFlow,
  MessageAddressObject,
  MessageStructureObject,
} from 'imapflow';
import { type AddressObject, type Attachment, simpleParser } from 'mailparser';
import MailComposer from 'nodemailer/lib/mail-composer';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ENV, type Env } from '../config/env.js';
import { MediaService } from '../media/media.service.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  MailAuthError,
  MailConnections,
  type MailCredentials,
  MailNetworkError,
  type Pooled,
} from './mail-connections.js';
import { MailHostError, resolveMailHost } from './mail-host.js';
import {
  bodyWithSignatureImage,
  readImageInfo,
  showSize,
  signatureImageView,
} from './signature-image.js';

const PASSWORD_CONTEXT = 'mail_account.password';
/** Larger messages are left to the person's mail app rather than read into memory here. */
const MESSAGE_MAX_BYTES = 40 * 1024 * 1024;
/** Inline pictures (cid:) up to this size are shown inside the message. */
const INLINE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
/** Every column but the signature picture itself, which only sending and its own page read. */
const ACCOUNT_FIELDS = {
  id: true,
  address: true,
  displayName: true,
  passwordEnc: true,
  signature: true,
  status: true,
  lastError: true,
  lastCheckedAt: true,
  signatureImageType: true,
  signatureImageWidth: true,
  signatureImageHeight: true,
  signatureImageSize: true,
  signatureImageUpdatedAt: true,
} as const;

export interface UploadedMailFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export interface MailAttachmentFile {
  fileName: string;
  contentType: string;
  content: Buffer;
}

function addr(a: MessageAddressObject | undefined): MailAddress | null {
  return a?.address ? { name: a.name ?? '', address: a.address } : null;
}
function addrs(list: MessageAddressObject[] | undefined): MailAddress[] {
  return (list ?? []).map(addr).filter((a): a is MailAddress => a !== null);
}
function parsedAddrs(v: AddressObject | AddressObject[] | undefined): MailAddress[] {
  const list = v ? (Array.isArray(v) ? v : [v]) : [];
  return list.flatMap((o) =>
    o.value.filter((x) => x.address).map((x) => ({ name: x.name || '', address: x.address ?? '' })),
  );
}

function hasAttachments(node: MessageStructureObject | undefined): boolean {
  if (!node) return false;
  if (node.disposition === 'attachment') return true;
  if (node.childNodes?.length) return node.childNodes.some(hasAttachments);
  // A picture shown in the message itself (a signature logo, cid:) is not an attachment.
  if (node.disposition === 'inline' && node.id) return false;
  return (
    Boolean(node.dispositionParameters?.filename ?? node.parameters?.name) &&
    !node.type.startsWith('text/')
  );
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) =>
    ch === '&'
      ? '&amp;'
      : ch === '<'
        ? '&lt;'
        : ch === '>'
          ? '&gt;'
          : ch === '"'
            ? '&quot;'
            : '&#39;',
  );
}

/** Plain text as a simple HTML part: line breaks kept, nothing from the text can become markup. */
export function textToHtml(text: string): string {
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${escapeHtml(text)}</div>`;
}

/**
 * Defence in depth: the page shows mail in a sandbox with no scripts, forms or remote content,
 * and this also takes out what could move that frame elsewhere.
 */
export function scrubHtml(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<(script|base|object|embed|applet)\b[^>]*>/gi, '')
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh[^>]*>/gi, '');
}

const PROVIDER_ERROR = (e: unknown): Problem => {
  if (e instanceof MailAuthError)
    return Problem.validation([{ path: 'password', message: e.message }]);
  if (e instanceof MailNetworkError || e instanceof MailHostError)
    return Problem.validation([{ path: 'address', message: e.message }]);
  return Problem.validation([
    { path: 'address', message: e instanceof Error ? e.message : 'The mail server refused.' },
  ]);
};

/**
 * Company email (ADR 0065): the business's mail server, each person's mailbox, and reading and
 * sending their mail. Mail is read live over IMAP and never copied into the CRM's database;
 * passwords are encrypted; nobody, administrators included, can open someone else's mailbox.
 */
@Injectable()
export class EmailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly media: MediaService,
    private readonly connections: MailConnections,
    @Inject(ENV) private readonly env: Env,
  ) {}

  // ───────────── The mail server (administrators) ─────────────

  async serverView(actor: StaffActor): Promise<MailServerView> {
    const server = await this.prisma.db.mailServer.findUnique({
      where: { organizationId: actor.organizationId },
    });
    const rows = await this.prisma.db.mailAccount.findMany({
      where: {
        organizationId: actor.organizationId,
        // The Founder is invisible to everyone else (ADR 0015).
        ...(actor.level === 0 ? {} : { user: { roles: { none: { role: { key: 'founder' } } } } }),
      },
      select: {
        userId: true,
        address: true,
        status: true,
        lastError: true,
        lastCheckedAt: true,
        createdAt: true,
        user: { select: { displayName: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return {
      server: server
        ? {
            imapHost: server.imapHost,
            imapPort: server.imapPort,
            smtpHost: server.smtpHost,
            smtpPort: server.smtpPort,
            smtpSecurity: server.smtpSecurity as MailServerSettings['smtpSecurity'],
            domains: server.domains,
            updatedAt: server.updatedAt.toISOString(),
          }
        : null,
      mailboxes: rows.map((r) => ({
        userId: r.userId,
        userName: r.user.displayName,
        address: r.address,
        status: r.status as MailboxStatus,
        lastError: r.lastError,
        lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null,
        connectedAt: r.createdAt.toISOString(),
      })),
    };
  }

  async saveServer(actor: StaffActor, input: MailServerInput): Promise<MailServerView> {
    for (const [path, host] of [
      ['imapHost', input.imapHost],
      ['smtpHost', input.smtpHost],
    ] as const) {
      try {
        await resolveMailHost(host, this.env.MAIL_ALLOW_PRIVATE_HOSTS);
      } catch (e) {
        throw Problem.validation([
          { path, message: e instanceof Error ? e.message : 'This server cannot be used.' },
        ]);
      }
    }
    const data = {
      imapHost: input.imapHost,
      imapPort: input.imapPort,
      smtpHost: input.smtpHost,
      smtpPort: input.smtpPort,
      smtpSecurity: input.smtpSecurity,
      domains: [...new Set(input.domains)],
      updatedBy: actor.userId,
    };
    await this.prisma.db.$transaction(async (tx) => {
      await tx.mailServer.upsert({
        where: { organizationId: actor.organizationId },
        create: { organizationId: actor.organizationId, ...data },
        update: data,
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'mail_server.saved',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'mail_server',
        entityId: actor.organizationId,
        diff: { ...data, updatedBy: undefined },
      });
    });
    return this.serverView(actor);
  }

  /** An administrator removes someone's mailbox (e.g. when they leave). Their mail is untouched. */
  async removeMailbox(actor: StaffActor, userId: string): Promise<void> {
    const row = await this.prisma.db.mailAccount.findFirst({
      where: { organizationId: actor.organizationId, userId },
      select: {
        id: true,
        userId: true,
        address: true,
        user: { select: { roles: { select: { role: { select: { key: true } } } } } },
      },
    });
    if (!row || (actor.level !== 0 && row.user.roles.some((r) => r.role.key === 'founder')))
      throw Problem.notFound();
    await this.disconnectRow(actor, row.id, row.userId, row.address);
  }

  // ───────────── My mailbox ─────────────

  async myMailbox(actor: StaffActor): Promise<MyMailboxView> {
    const [server, row] = await Promise.all([
      this.prisma.db.mailServer.findUnique({ where: { organizationId: actor.organizationId } }),
      this.prisma.db.mailAccount.findUnique({
        where: { userId: actor.userId },
        select: ACCOUNT_FIELDS,
      }),
    ]);
    return {
      serverConfigured: Boolean(server),
      domains: server?.domains ?? [],
      mailbox: row
        ? {
            address: row.address,
            displayName: row.displayName,
            signature: row.signature,
            signatureImage: signatureImageView(row),
            status: row.status as MailboxStatus,
            lastError: row.lastError,
            lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
          }
        : null,
    };
  }

  /** Connects (or updates) the caller's mailbox after signing in to IMAP and SMTP with it. */
  async connect(actor: StaffActor, input: MailboxConnectInput): Promise<MyMailboxView> {
    const server = await this.server(actor.organizationId);
    const domain = input.address.split('@')[1] ?? '';
    if (server.domains.length && !server.domains.includes(domain))
      throw Problem.validation([
        {
          path: 'address',
          message: `Use your company address (${server.domains.map((d) => `@${d}`).join(', ')}).`,
        },
      ]);
    const existing = await this.prisma.db.mailAccount.findUnique({
      where: { userId: actor.userId },
      select: ACCOUNT_FIELDS,
    });
    const taken = await this.prisma.db.mailAccount.findFirst({
      where: {
        organizationId: actor.organizationId,
        address: input.address,
        NOT: { userId: actor.userId },
      },
      select: { id: true },
    });
    if (taken)
      throw Problem.validation([
        { path: 'address', message: 'Someone else has already connected this mailbox.' },
      ]);
    const sameAddress = existing?.address === input.address;
    const password =
      input.password ||
      (existing && sameAddress ? this.crypto.decrypt(existing.passwordEnc, PASSWORD_CONTEXT) : '');
    if (!password)
      throw Problem.validation([{ path: 'password', message: 'Enter the mailbox password.' }]);

    // Only a new address or password needs a sign-in; a new name or signature does not.
    const check =
      !existing || !sameAddress || Boolean(input.password) || existing.status !== 'connected';
    if (check) {
      try {
        await this.connections.verify({
          userId: actor.userId,
          address: input.address,
          password,
          server,
        });
      } catch (e) {
        throw PROVIDER_ERROR(e);
      }
    }
    const data = {
      address: input.address,
      displayName: input.displayName,
      signature: input.signature,
      passwordEnc: this.crypto.encrypt(password, PASSWORD_CONTEXT),
      ...(check ? { status: 'connected', lastError: null, lastCheckedAt: new Date() } : {}),
    };
    await this.prisma.db.$transaction(async (tx) => {
      const saved = existing
        ? await tx.mailAccount.update({
            where: { id: existing.id },
            data: { ...data, version: { increment: 1 } },
          })
        : await tx.mailAccount.create({
            data: {
              organizationId: actor.organizationId,
              branchId: actor.branchId,
              userId: actor.userId,
              ...data,
            },
          });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: existing ? 'mail_account.updated' : 'mail_account.connected',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'mail_account',
        entityId: saved.id,
        metadata: {
          address: input.address,
          passwordChanged: Boolean(input.password),
          signatureChanged: existing ? existing.signature !== input.signature : true,
        },
      });
    });
    await this.connections.drop(actor.userId);
    return this.myMailbox(actor);
  }

  async disconnect(actor: StaffActor): Promise<void> {
    const row = await this.prisma.db.mailAccount.findUnique({
      where: { userId: actor.userId },
      select: { id: true, userId: true, address: true },
    });
    if (!row) return;
    await this.disconnectRow(actor, row.id, row.userId, row.address);
  }

  /**
   * Sets the photo or logo under the caller's signature. Its bytes decide what it is: only PNG and
   * JPEG, scanned for viruses, kept with the mailbox.
   */
  async setSignatureImage(
    actor: StaffActor,
    file: UploadedMailFile | undefined,
  ): Promise<MyMailboxView> {
    const row = await this.prisma.db.mailAccount.findUnique({
      where: { userId: actor.userId },
      select: { id: true, signatureImageUpdatedAt: true },
    });
    if (!row) throw Problem.notConfigured('Connect your mailbox first.');
    if (!file?.buffer.length)
      throw Problem.validation([{ path: 'file', message: 'Choose a picture.' }]);
    if (file.buffer.length > SIGNATURE_IMAGE_MAX_BYTES)
      throw Problem.validation([
        {
          path: 'file',
          message: 'The picture can be 300 KB at most. Save it smaller and try again.',
        },
      ]);
    const info = readImageInfo(file.buffer);
    if (!info) throw Problem.validation([{ path: 'file', message: 'Use a PNG or JPEG picture.' }]);
    const small = Math.min(info.width, info.height);
    const big = Math.max(info.width, info.height);
    if (small < SIGNATURE_IMAGE_MIN_SIDE || big > SIGNATURE_IMAGE_MAX_SIDE)
      throw Problem.validation([
        {
          path: 'file',
          message: `Use a picture between ${String(SIGNATURE_IMAGE_MIN_SIDE)} and ${String(SIGNATURE_IMAGE_MAX_SIDE)} pixels on each side.`,
        },
      ]);
    await this.media.scan(new Uint8Array(file.buffer));
    await this.prisma.db.$transaction(async (tx) => {
      await tx.mailAccount.update({
        where: { id: row.id },
        data: {
          signatureImage: new Uint8Array(file.buffer),
          signatureImageType: info.contentType,
          signatureImageWidth: info.width,
          signatureImageHeight: info.height,
          signatureImageSize: file.buffer.length,
          signatureImageUpdatedAt: new Date(),
          version: { increment: 1 },
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: row.signatureImageUpdatedAt
          ? 'mail_account.signature_image_replaced'
          : 'mail_account.signature_image_added',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'mail_account',
        entityId: row.id,
        metadata: {
          contentType: info.contentType,
          width: info.width,
          height: info.height,
          size: file.buffer.length,
        },
      });
    });
    return this.myMailbox(actor);
  }

  async removeSignatureImage(actor: StaffActor): Promise<MyMailboxView> {
    const row = await this.prisma.db.mailAccount.findUnique({
      where: { userId: actor.userId },
      select: { id: true, signatureImageUpdatedAt: true },
    });
    if (!row) throw Problem.notConfigured('Connect your mailbox first.');
    if (row.signatureImageUpdatedAt)
      await this.prisma.db.$transaction(async (tx) => {
        await tx.mailAccount.update({
          where: { id: row.id },
          data: {
            signatureImage: null,
            signatureImageType: null,
            signatureImageWidth: null,
            signatureImageHeight: null,
            signatureImageSize: null,
            signatureImageUpdatedAt: null,
            version: { increment: 1 },
          },
        });
        await this.audit.recordIn(tx, {
          organizationId: actor.organizationId,
          action: 'mail_account.signature_image_removed',
          actorId: actor.userId,
          impersonatorId: actor.impersonatorId,
          entityType: 'mail_account',
          entityId: row.id,
        });
      });
    return this.myMailbox(actor);
  }

  /** The caller's own signature picture, for their settings and the message they are writing. */
  async signatureImageFile(actor: StaffActor): Promise<{ content: Buffer; contentType: string }> {
    const row = await this.prisma.db.mailAccount.findUnique({
      where: { userId: actor.userId },
      select: { signatureImage: true, signatureImageType: true },
    });
    if (!row?.signatureImage || !row.signatureImageType) throw Problem.notFound();
    return { content: Buffer.from(row.signatureImage), contentType: row.signatureImageType };
  }

  private async disconnectRow(
    actor: StaffActor,
    id: string,
    userId: string,
    address: string,
  ): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      await tx.mailAccount.delete({ where: { id } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'mail_account.disconnected',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'mail_account',
        entityId: id,
        metadata: { address, userId },
      });
    });
    await this.connections.drop(userId);
  }

  // ───────────── Reading ─────────────

  async folders(actor: StaffActor): Promise<MailFolderView[]> {
    return this.imap(actor, async (client, p) => {
      const out: MailFolderView[] = [];
      for (const folder of MAIL_FOLDERS) {
        const path = await this.connections.folderPath(client, p, folder);
        if (!path) continue;
        const st = await client.status(path, { messages: true, unseen: true });
        if (!st) continue;
        out.push({ folder, total: st.messages ?? 0, unread: st.unseen ?? 0 });
      }
      return out;
    });
  }

  async unread(actor: StaffActor): Promise<{ unread: number | null }> {
    const row = await this.prisma.db.mailAccount.findUnique({
      where: { userId: actor.userId },
      select: { status: true },
    });
    if (!row || row.status !== 'connected') return { unread: null };
    try {
      return await this.imap(actor, async (client) => {
        const st = await client.status('INBOX', { unseen: true });
        return { unread: st ? (st.unseen ?? 0) : null };
      });
    } catch {
      return { unread: null };
    }
  }

  async list(actor: StaffActor, q: MailListQuery): Promise<MailList> {
    return this.imap(actor, async (client, p) => {
      const path = await this.connections.folderPath(client, p, q.folder);
      if (!path) return { rows: [], total: 0, more: false };
      const lock = await client.getMailboxLock(path, { readOnly: true });
      try {
        const box = client.mailbox;
        const exists = box ? box.exists : 0;
        const query = {
          uid: true,
          envelope: true,
          flags: true,
          bodyStructure: true,
          internalDate: true,
        };
        let fetched: FetchMessageObject[];
        let total: number;
        const start = (q.page - 1) * MAIL_PAGE_SIZE;
        if (!q.q && !q.unread) {
          total = exists;
          const hi = exists - start;
          const lo = Math.max(1, hi - MAIL_PAGE_SIZE + 1);
          fetched = hi >= 1 ? await client.fetchAll(`${String(lo)}:${String(hi)}`, query) : [];
        } else {
          const found = await client.search(
            { ...(q.q ? { text: q.q } : {}), ...(q.unread ? { seen: false } : { all: true }) },
            { uid: true },
          );
          const uids = (Array.isArray(found) ? found : []).sort((a, b) => b - a);
          total = uids.length;
          const page = uids.slice(start, start + MAIL_PAGE_SIZE);
          fetched = page.length ? await client.fetchAll(page.join(','), query, { uid: true }) : [];
        }
        const rows = fetched.sort((a, b) => b.uid - a.uid).map((m) => this.summary(q.folder, m));
        return { rows, total, more: start + rows.length < total };
      } finally {
        lock.release();
      }
    });
  }

  async message(actor: StaffActor, ref: MailRef): Promise<MailMessageView> {
    const { meta, source } = await this.source(actor, ref, true);
    const parsed = await simpleParser(source, { skipImageLinks: true, skipTextLinks: true });
    let html = typeof parsed.html === 'string' ? parsed.html : null;
    const shownInline = new Set<number>();
    if (html) {
      parsed.attachments.forEach((a, i) => {
        if (!a.cid || !a.contentType.startsWith('image/') || a.size > INLINE_IMAGE_MAX_BYTES)
          return;
        const cid = a.cid.replace(/[<>]/g, '');
        const needle = `cid:${cid}`;
        if (!html?.includes(needle)) return;
        html = html
          .split(needle)
          .join(`data:${a.contentType};base64,${a.content.toString('base64')}`);
        shownInline.add(i);
      });
      html = scrubHtml(html);
    }
    const attachments: MailAttachmentView[] = parsed.attachments
      .map((a, index) => ({ a, index }))
      .filter(({ index }) => !shownInline.has(index))
      .map(({ a, index }) => ({
        index,
        fileName: a.filename ?? `attachment-${String(index + 1)}`,
        contentType: a.contentType,
        size: a.size,
      }));
    return {
      ...this.summary(ref.folder, meta),
      seen: true,
      messageId: parsed.messageId ?? null,
      cc: parsedAddrs(parsed.cc),
      replyTo: parsedAddrs(parsed.replyTo),
      html,
      text: parsed.text ?? '',
      attachments,
    };
  }

  /** One attachment, virus-scanned before it reaches the browser. */
  async attachment(actor: StaffActor, ref: MailRef, index: number): Promise<MailAttachmentFile> {
    const { source } = await this.source(actor, ref, false);
    const parsed = await simpleParser(source, { skipImageLinks: true, skipTextLinks: true });
    const a: Attachment | undefined = parsed.attachments[index];
    if (!a) throw Problem.notFound();
    await this.media.scan(new Uint8Array(a.content));
    return {
      fileName: a.filename ?? `attachment-${String(index + 1)}`,
      contentType: a.contentType,
      content: a.content,
    };
  }

  async setFlags(
    actor: StaffActor,
    ref: MailRef,
    flags: { seen?: boolean | undefined; flagged?: boolean | undefined },
  ): Promise<void> {
    await this.imap(actor, async (client, p) => {
      const path = await this.folderOrThrow(client, p, ref.folder);
      const lock = await client.getMailboxLock(path);
      try {
        const add: string[] = [];
        const remove: string[] = [];
        if (flags.seen !== undefined) (flags.seen ? add : remove).push('\\Seen');
        if (flags.flagged !== undefined) (flags.flagged ? add : remove).push('\\Flagged');
        if (add.length) await client.messageFlagsAdd(String(ref.uid), add, { uid: true });
        if (remove.length) await client.messageFlagsRemove(String(ref.uid), remove, { uid: true });
      } finally {
        lock.release();
      }
    });
  }

  /** To Trash; from Trash (or with no Trash folder), deleted for good. */
  async remove(actor: StaffActor, ref: MailRef): Promise<{ deleted: 'trash' | 'permanently' }> {
    return this.imap(actor, async (client, p) => {
      const path = await this.folderOrThrow(client, p, ref.folder);
      const trash = await this.connections.folderPath(client, p, 'trash');
      const lock = await client.getMailboxLock(path);
      try {
        if (trash && ref.folder !== 'trash') {
          const moved = await client.messageMove(String(ref.uid), trash, { uid: true });
          if (!moved) throw Problem.notFound();
          return { deleted: 'trash' as const };
        }
        await client.messageDelete(String(ref.uid), { uid: true });
        return { deleted: 'permanently' as const };
      } finally {
        lock.release();
      }
    });
  }

  // ───────────── Sending ─────────────

  async send(
    actor: StaffActor,
    input: MailSendInput,
    files: UploadedMailFile[],
  ): Promise<MailSendResult> {
    const creds = await this.credentials(actor);
    const row = await this.prisma.db.mailAccount.findUniqueOrThrow({
      where: { userId: actor.userId },
      select: {
        id: true,
        displayName: true,
        signature: true,
        signatureImage: true,
        signatureImageType: true,
        signatureImageWidth: true,
        signatureImageHeight: true,
      },
    });
    for (const f of files) await this.media.scan(new Uint8Array(f.buffer));

    const attachments: { filename: string; content: Buffer; contentType: string }[] = files.map(
      (f) => ({ filename: f.originalname, content: f.buffer, contentType: f.mimetype }),
    );
    let inReplyTo: string | undefined;
    let references: string[] | undefined;
    if (input.replyTo) {
      const { source } = await this.source(actor, input.replyTo, false);
      const orig = await simpleParser(source, { skipHtmlToText: true, skipImageLinks: true });
      if (orig.messageId) {
        inReplyTo = orig.messageId;
        const prev = orig.references
          ? Array.isArray(orig.references)
            ? orig.references
            : [orig.references]
          : [];
        references = [...prev, orig.messageId];
      }
    }
    if (input.forwardOf) {
      const { source } = await this.source(actor, input.forwardOf, false);
      const orig = await simpleParser(source, { skipHtmlToText: true, skipImageLinks: true });
      for (const a of orig.attachments)
        attachments.push({
          filename: a.filename ?? 'attachment',
          content: a.content,
          contentType: a.contentType,
        });
    }
    const size = attachments.reduce((n, a) => n + a.content.length, 0);
    if (size > MAIL_ATTACHMENTS_MAX_BYTES)
      throw Problem.validation([
        { path: 'files', message: 'Attachments can be 20 MB at most in one message.' },
      ]);

    // The signature picture travels inside the message (cid:), so it shows without the reader
    // loading anything from us, and nobody learns when the mail is opened.
    let html = textToHtml(input.body);
    const inline: { filename: string; content: Buffer; contentType: string; cid: string }[] = [];
    if (
      input.signatureImage &&
      row.signatureImage &&
      row.signatureImageType &&
      row.signatureImageWidth &&
      row.signatureImageHeight
    ) {
      const cid = `signature-${row.id}@${creds.address.split('@')[1] ?? 'mail'}`;
      const { showWidth, showHeight } = showSize(row.signatureImageWidth, row.signatureImageHeight);
      const img = `<div style="margin-top:8px"><img src="cid:${cid}" width="${String(showWidth)}" height="${String(showHeight)}" alt="" style="display:block;border:0;width:${String(showWidth)}px;height:auto;max-width:100%"></div>`;
      html = bodyWithSignatureImage(input.body, row.signature, img, textToHtml);
      inline.push({
        filename: row.signatureImageType === 'image/png' ? 'signature.png' : 'signature.jpg',
        content: Buffer.from(row.signatureImage),
        contentType: row.signatureImageType,
        cid,
      });
    }

    const name = (row.displayName || actor.displayName).replace(/["\\\r\n]/g, '');
    const composer = new MailComposer({
      from: { name, address: creds.address },
      to: input.to,
      cc: input.cc,
      bcc: input.bcc,
      subject: input.subject,
      text: input.body,
      html,
      attachments: [...attachments, ...inline],
      ...(inReplyTo ? { inReplyTo, references } : {}),
    });
    const mail = composer.compile();
    // Bcc stays out of the headers that are sent, but SMTP must still deliver to it.
    mail.keepBcc = false;
    const raw = await mail.build();
    const messageId = mail.messageId();

    const transport = await this.connections.smtp(creds).catch((e: unknown) => {
      throw this.useError(e);
    });
    try {
      await transport.sendMail({
        envelope: { from: creds.address, to: [...input.to, ...input.cc, ...input.bcc] },
        raw,
      });
    } catch (e) {
      const err = this.connections.smtpError(e);
      if (err instanceof MailAuthError) await this.markError(actor.userId, err.message);
      throw this.useError(err);
    } finally {
      transport.close();
    }

    // The copy in Sent, and the answered mark on the original: the message is already gone, so a
    // failure here is reported, not thrown.
    let savedToSent = false;
    try {
      await this.imap(actor, async (client, p) => {
        const sent = await this.connections.folderPath(client, p, 'sent');
        if (sent) savedToSent = Boolean(await client.append(sent, raw, ['\\Seen']));
        if (input.replyTo) {
          const path = await this.connections.folderPath(client, p, input.replyTo.folder);
          if (path) {
            const lock = await client.getMailboxLock(path);
            try {
              await client.messageFlagsAdd(String(input.replyTo.uid), ['\\Answered'], {
                uid: true,
              });
            } finally {
              lock.release();
            }
          }
        }
      });
    } catch {
      /* reported through savedToSent */
    }

    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'mail.sent',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'mail_account',
      entityId: row.id,
      metadata: {
        messageId,
        recipients: input.to.length + input.cc.length + input.bcc.length,
        attachments: attachments.length,
        signatureImage: inline.length > 0,
        reply: Boolean(input.replyTo),
        forward: Boolean(input.forwardOf),
      },
    });
    return { messageId, savedToSent };
  }

  // ───────────── Helpers ─────────────

  private summary(folder: MailFolder, m: FetchMessageObject): MailSummary {
    const env = m.envelope;
    const flags = m.flags ?? new Set<string>();
    const rawDate = env?.date ?? m.internalDate ?? null;
    const date = rawDate === null ? null : new Date(rawDate);
    return {
      uid: m.uid,
      folder,
      from: addr(env?.from?.[0]),
      to: addrs(env?.to),
      subject: env?.subject ?? '',
      date: date && !Number.isNaN(date.getTime()) ? date.toISOString() : null,
      seen: flags.has('\\Seen'),
      flagged: flags.has('\\Flagged'),
      answered: flags.has('\\Answered'),
      hasAttachments: hasAttachments(m.bodyStructure),
    };
  }

  /** The raw message and its envelope (fetched with BODY.PEEK); `markSeen` marks it read. */
  private async source(
    actor: StaffActor,
    ref: MailRef,
    markSeen: boolean,
  ): Promise<{ meta: FetchMessageObject; source: Buffer }> {
    return this.imap(actor, async (client, p) => {
      const path = await this.folderOrThrow(client, p, ref.folder);
      const lock = await client.getMailboxLock(path);
      try {
        const head = await client.fetchOne(
          String(ref.uid),
          {
            uid: true,
            size: true,
            envelope: true,
            flags: true,
            bodyStructure: true,
            internalDate: true,
          },
          { uid: true },
        );
        if (!head) throw Problem.notFound('This message is no longer in this folder.');
        if ((head.size ?? 0) > MESSAGE_MAX_BYTES)
          throw Problem.validation([
            {
              path: 'uid',
              message: 'This message is too large to open here. Open it in your mail app.',
            },
          ]);
        const body = await client.fetchOne(String(ref.uid), { source: true }, { uid: true });
        if (!body || !body.source) throw Problem.notFound();
        if (markSeen && !head.flags?.has('\\Seen'))
          await client.messageFlagsAdd(String(ref.uid), ['\\Seen'], { uid: true });
        return { meta: head, source: body.source };
      } finally {
        lock.release();
      }
    });
  }

  private async folderOrThrow(client: ImapFlow, p: Pooled, folder: MailFolder): Promise<string> {
    const path = await this.connections.folderPath(client, p, folder);
    if (!path) throw Problem.notFound('Your mailbox has no such folder.');
    return path;
  }

  private async server(organizationId: string): Promise<MailServerSettings> {
    const s = await this.prisma.db.mailServer.findUnique({ where: { organizationId } });
    if (!s)
      throw Problem.notConfigured(
        'Company email is not set up yet. An administrator enters the mail server in Settings.',
      );
    return {
      imapHost: s.imapHost,
      imapPort: s.imapPort,
      smtpHost: s.smtpHost,
      smtpPort: s.smtpPort,
      smtpSecurity: s.smtpSecurity as MailServerSettings['smtpSecurity'],
      domains: s.domains,
    };
  }

  private async credentials(actor: StaffActor): Promise<MailCredentials & { failing: boolean }> {
    const [server, row] = await Promise.all([
      this.server(actor.organizationId),
      this.prisma.db.mailAccount.findUnique({
        where: { userId: actor.userId },
        select: { address: true, passwordEnc: true, status: true },
      }),
    ]);
    if (!row) throw Problem.notConfigured('Connect your mailbox first.');
    return {
      userId: actor.userId,
      address: row.address,
      password: this.crypto.decrypt(row.passwordEnc, PASSWORD_CONTEXT),
      server,
      failing: row.status !== 'connected',
    };
  }

  private async imap<T>(
    actor: StaffActor,
    fn: (client: ImapFlow, p: Pooled) => Promise<T>,
  ): Promise<T> {
    const creds = await this.credentials(actor);
    try {
      const out = await this.connections.withImap(creds, fn);
      if (creds.failing) await this.markOk(actor.userId);
      return out;
    } catch (e) {
      if (e instanceof MailAuthError) await this.markError(actor.userId, e.message);
      throw this.useError(e);
    }
  }

  /** Errors while using the mailbox (not while connecting it). */
  private useError(e: unknown): unknown {
    if (e instanceof Problem) return e;
    if (e instanceof MailAuthError)
      return Problem.conflict(
        `${e.message} If the password changed, enter the new one in Company email settings.`,
      );
    if (e instanceof MailNetworkError || e instanceof MailHostError)
      return Problem.notConfigured(e.message);
    return Problem.validation([
      { path: 'mail', message: e instanceof Error ? e.message : 'The mail server refused.' },
    ]);
  }

  private async markError(userId: string, message: string): Promise<void> {
    await this.prisma.db.mailAccount.updateMany({
      where: { userId },
      data: { status: 'error', lastError: message, lastCheckedAt: new Date() },
    });
    await this.connections.drop(userId);
  }

  private async markOk(userId: string): Promise<void> {
    await this.prisma.db.mailAccount.updateMany({
      where: { userId, status: 'error' },
      data: { status: 'connected', lastError: null, lastCheckedAt: new Date() },
    });
  }
}
