import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { uuidv7 } from 'uuidv7';
import { appendAudit, type Prisma, type PrismaClient } from '@flydesk/db';
import { MAX_MEDIA_BYTES } from '@flydesk/shared';
import { scanWithClamd } from '../media/clamav.js';
import { mediaKey, type ObjectStore } from '../media/storage.js';
import { previewOf } from '../whatsapp/normalize.js';
import {
  csvContact,
  csvConversation,
  csvKind,
  csvMessage,
  csvRecords,
  parseCsv,
  type CsvConversation,
} from './csv.js';
import { mapContact, mapMessage, mapUsers, type RioContact, type RioMessage } from './map.js';

/**
 * Loads a raw Respond.io export into FlyDesk Chats (ADR 0026). The export folder holds:
 *
 *   contacts.jsonl            one POST /v2/contact/list item per line
 *   messages/<contactId>.jsonl one GET /v2/contact/{id}/message/list item per line
 *   media.jsonl               {"messageId", "url", "path", "mimeType"?, "fileName"?} per saved file
 *   media/                    the saved files (paths in media.jsonl are relative to the folder)
 *   users.json                optional GET /v2/space/user list, to credit staff replies
 *
 * or the Data export CSVs (Contacts, Messages, Conversations). Respond.io staff become FlyDesk
 * users through `assigneesFile` (respondio,flydesk rows: a Respond.io email or user id, and a
 * FlyDesk email or staff ID), or by having the same email in both.
 *
 * A .json file holding an array, or an API page ({ items: [...] }), works wherever a .jsonl does.
 * Safe to run again: messages already in FlyDesk (by WhatsApp id or Respond.io id) are skipped, so
 * a second run only adds what is new.
 */

export interface ImportAccount {
  id: string;
  organizationId: string;
  branchId: string;
  departmentId: string | null;
}

export interface RespondIoImportOptions {
  dir: string;
  prisma: PrismaClient;
  account: ImportAccount;
  /** Needed to save files; without it, files are reported as not saved. */
  store: Pick<ObjectStore, 'put'> | null;
  clamav: { host: string; port: number } | null;
  /** Respond.io channel ids to load; empty means every channel in the export. */
  channelIds: ReadonlySet<string>;
  /** Download files the export folder lacks from their Respond.io links (while the plan lasts). */
  fetchFiles: boolean;
  /** Folder holding the files and their index.csv (message_id, file, error, ...), when apart. */
  mediaDir?: string;
  /** Time zone of the Data export's times, which carry no offset (e.g. "Asia/Dubai"). */
  csvTimeZone?: string;
  /**
   * When FlyDesk started receiving the number itself. A customer message at or after this time is
   * left out when FlyDesk already holds the same message (same chat, kind and text, within
   * LATE_MATCH_MS); one FlyDesk missed is still imported. Staff replies sent from Respond.io are
   * always imported, since WhatsApp never passes another app's sent messages to FlyDesk.
   */
  until?: Date;
  /** CSV of respondio,flydesk: Respond.io email or user id → FlyDesk email or staff ID. */
  assigneesFile?: string;
  dryRun: boolean;
  log: (line: string) => void;
}

export interface ContactReport {
  respondioId: string;
  phone: string;
  name: string;
  /** Messages in the export for the chosen channels. */
  exported: number;
  imported: number;
  alreadyThere: number;
  /** Exported messages found in FlyDesk after this run (should equal `exported`). */
  inFlyDesk: number;
  files: number;
  filesSaved: number;
  first: string;
  last: string;
  note: string;
}

export interface ImportTotals {
  contactsRead: number;
  contactsCreated: number;
  contactsMatched: number;
  contactsWithoutPhone: number;
  chatsCreated: number;
  messagesRead: number;
  messagesImported: number;
  messagesAlreadyThere: number;
  messagesOtherChannel: number;
  messagesWithoutTime: number;
  /** Customer messages at or after `until` in the export (for the chosen channels). */
  messagesAfterUntil: number;
  /** Of those, the ones FlyDesk had already received, left out. */
  messagesAfterCutoff: number;
  /** Of those, the ones FlyDesk had not received, imported. */
  messagesAfterCutoffAdded: number;
  messagesOfSkippedContacts: number;
  filesSaved: number;
  filesMissing: number;
  filesBlocked: number;
  /** Exported messages (chosen channels, known contacts) not found in FlyDesk after the run. */
  unreconciled: number;
  channelsSeen: Record<string, number>;
  /** Closing notes from the Conversations export, added to their chats. */
  notesImported: number;
  /** Chats and staff replies credited to a FlyDesk user, and those left to nobody. */
  staffMatched: number;
  staffUnmatched: number;
}

interface MediaEntry {
  path: string;
  url: string | undefined;
  mimeType: string | undefined;
  fileName: string | undefined;
}

type Obj = Record<string, unknown>;

async function* records(path: string): AsyncGenerator {
  if (path.endsWith('.jsonl') || path.endsWith('.ndjson')) {
    const lines = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity });
    for await (const line of lines) {
      const t = line.trim();
      if (t) yield JSON.parse(t) as unknown;
    }
    return;
  }
  const data = JSON.parse(await readFile(path, 'utf8')) as unknown;
  const list = Array.isArray(data)
    ? data
    : typeof data === 'object' && data !== null && Array.isArray((data as Obj).items)
      ? ((data as Obj).items as unknown[])
      : [data];
  yield* list;
}

/** One file, or every .json/.jsonl file in a folder (sorted, so pages stay in order). */
function sources(base: string, name: string): string[] {
  for (const ext of ['.jsonl', '.ndjson', '.json']) {
    if (existsSync(base + name + ext)) return [base + name + ext];
  }
  const folder = base + name;
  if (existsSync(folder) && statSync(folder).isDirectory())
    return readdirSync(folder)
      .filter((f) => /\.(jsonl|ndjson|json)$/.test(f))
      .sort()
      .map((f) => join(folder, f));
  return [];
}

async function readAll(paths: string[]): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const p of paths) for await (const r of records(p)) out.push(r);
  return out;
}

interface ExportSource {
  kind: 'api' | 'csv';
  contacts(): AsyncGenerator;
  messages(contactId: string): Promise<unknown[]>;
  /** Every contact id that has messages, to report messages without a contact record. */
  messageContactIds(): string[];
  /** Rows of the Conversations export (CSV only). */
  conversations: CsvConversation[];
  /** Respond.io user id → email, worked out from who held each contact's chat (CSV only). */
  userEmails: Map<string, string>;
}

function apiSource(base: string): ExportSource | null {
  const contactFiles = sources(base, 'contacts');
  if (!contactFiles.length) return null;
  const msgDir = base + 'messages';
  return {
    kind: 'api',
    async *contacts() {
      for (const f of contactFiles) yield* records(f);
    },
    messages: (id) => readAll(sources(msgDir + sep, id)),
    messageContactIds: () =>
      existsSync(msgDir)
        ? readdirSync(msgDir).map((f) => f.replace(/\.(jsonl|ndjson|json)$/, ''))
        : [],
    conversations: [],
    userEmails: new Map(),
  };
}

/** The Data export CSVs, in the folder itself or in csv/ (one Messages file per year is fine). */
async function csvSource(dir: string, timeZone: string): Promise<ExportSource | null> {
  const files = [dir, join(dir, 'csv')]
    .filter((d) => existsSync(d) && statSync(d).isDirectory())
    .flatMap((d) =>
      readdirSync(d)
        .filter((f) => f.toLowerCase().endsWith('.csv'))
        .sort()
        .map((f) => join(d, f)),
    );
  const contacts: Record<string, string>[] = [];
  const conversations: CsvConversation[] = [];
  const byContact = new Map<string, unknown[]>();
  for (const f of files) {
    const rows = csvRecords(await readFile(f, 'utf8'));
    const kind = csvKind(rows[0]);
    if (kind === 'contacts') contacts.push(...rows);
    else if (kind === 'conversations')
      conversations.push(...rows.map((r) => csvConversation(r, timeZone)));
    else if (kind === 'messages')
      for (const r of rows) {
        const m = csvMessage(r, timeZone);
        const id = m.contactId ?? '';
        byContact.set(id, [...(byContact.get(id) ?? []), m]);
      }
  }
  if (!contacts.length && !byContact.size) return null;
  return {
    conversations,
    userEmails: userEmailsFrom(
      conversations,
      byContact,
      new Map(
        contacts.flatMap((r) => {
          const c = csvContact(r, timeZone);
          const a = c.assignee as { email?: string } | undefined;
          return typeof c.id === 'string' && a?.email ? [[c.id, a.email.toLowerCase()]] : [];
        }),
      ),
    ),
    kind: 'csv',
    async *contacts() {
      for (const r of contacts) {
        await Promise.resolve();
        yield csvContact(r, timeZone);
      }
    },
    messages: (id) => Promise.resolve(byContact.get(id) ?? []),
    messageContactIds: () => [...byContact.keys()],
  };
}

/**
 * The Contacts export names each contact's holder by email; the Conversations export names the
 * holder of the contact's chat by user id. Where both are present they are usually the same
 * person, so each user id takes the email it is paired with most often (an email used by one id).
 * Ids that never held a listed chat are then matched by their replies: an id whose replies go
 * mostly (60% or more, at least 10) to contacts held by one email is taken to be that person.
 */
function userEmailsFrom(
  conversations: CsvConversation[],
  messagesOf: Map<string, unknown[]>,
  emailOfContact: Map<string, string>,
): Map<string, string> {
  const votes = new Map<string, Map<string, number>>();
  for (const c of conversations) {
    const email = c.contactId ? emailOfContact.get(c.contactId) : undefined;
    if (!email || !c.assigneeId || !/^\d+$/.test(c.assigneeId)) continue;
    const v = votes.get(c.assigneeId) ?? new Map<string, number>();
    v.set(email, (v.get(email) ?? 0) + 1);
    votes.set(c.assigneeId, v);
  }
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const [id, v] of votes) {
    const best = [...v].sort((a, b) => b[1] - a[1])[0];
    if (best && !taken.has(best[0])) {
      out.set(id, best[0]);
      taken.add(best[0]);
    }
  }
  const replies = new Map<string, Map<string, number>>();
  for (const [contactId, list] of messagesOf) {
    const email = emailOfContact.get(contactId);
    if (!email) continue;
    for (const m of list) {
      const x = m as { traffic?: unknown; sender?: { userId?: unknown } };
      const id = typeof x.sender?.userId === 'string' ? x.sender.userId : undefined;
      if (x.traffic !== 'outgoing' || !id || !/^\d+$/.test(id) || out.has(id)) continue;
      const v = replies.get(id) ?? new Map<string, number>();
      v.set(email, (v.get(email) ?? 0) + 1);
      replies.set(id, v);
    }
  }
  const total = (v: Map<string, number>) => [...v.values()].reduce((a, b) => a + b, 0);
  for (const [id, v] of [...replies].sort((a, b) => total(b[1]) - total(a[1]))) {
    const best = [...v].sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] >= 10 && best[1] >= 0.6 * total(v) && !taken.has(best[0])) {
      out.set(id, best[0]);
      taken.add(best[0]);
    }
  }
  return out;
}

/** The mapping file: respondio,flydesk per line; a header line is allowed. */
async function readAssignees(path: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [from, to] of parseCsv(await readFile(path, 'utf8'))) {
    const a = from?.trim().toLowerCase();
    const b = to?.trim().toLowerCase();
    if (!a || !b || a.startsWith('respond')) continue;
    out.set(a, b);
  }
  return out;
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : undefined;

/** Keeps a manifest path inside the export folder. */
function inside(dir: string, rel: string): string | null {
  const full = resolve(dir, rel);
  return full.startsWith(resolve(dir) + sep) ? full : null;
}

const REF_PREFIX = 'respondio:';
const NOTE_PREFIX = 'respondio-note:';
/** How far apart Respond.io's time and FlyDesk's time for the same customer message may be. */
const LATE_MATCH_MS = 10 * 60_000;

const bodyOf = (c: unknown): string | undefined => {
  const b = (c as { body?: unknown } | null)?.body;
  return typeof b === 'string' ? b.trim() : undefined;
};

export async function importRespondIo(o: RespondIoImportOptions): Promise<{
  totals: ImportTotals;
  contacts: ContactReport[];
}> {
  const { prisma, account } = o;
  const dir = resolve(o.dir);
  const base = dir + sep;
  const totals: ImportTotals = {
    contactsRead: 0,
    contactsCreated: 0,
    contactsMatched: 0,
    contactsWithoutPhone: 0,
    chatsCreated: 0,
    messagesRead: 0,
    messagesImported: 0,
    messagesAlreadyThere: 0,
    messagesOtherChannel: 0,
    messagesWithoutTime: 0,
    messagesAfterUntil: 0,
    messagesAfterCutoff: 0,
    messagesAfterCutoffAdded: 0,
    messagesOfSkippedContacts: 0,
    filesSaved: 0,
    filesMissing: 0,
    filesBlocked: 0,
    unreconciled: 0,
    channelsSeen: {},
    notesImported: 0,
    staffMatched: 0,
    staffUnmatched: 0,
  };
  const reports: ContactReport[] = [];

  const source = apiSource(base) ?? (await csvSource(dir, o.csvTimeZone ?? 'UTC'));
  if (!source) throw new Error(`No contacts.jsonl or Respond.io CSV export in ${dir}.`);
  o.log(`Reading the Respond.io ${source.kind === 'api' ? 'API' : 'CSV'} export in ${dir}`);
  if (source.kind === 'csv' && !o.csvTimeZone)
    throw new Error(
      'The Data export times have no time zone: say which with --csv-timezone (e.g. Asia/Dubai).',
    );

  // Saved files, by Respond.io message id and by original URL.
  const byMessage = new Map<string, MediaEntry[]>();
  const byUrl = new Map<string, MediaEntry>();
  const addEntry = (root: string, m: Obj) => {
    const rel = str(m.path) ?? str(m.file);
    if (!rel || str(m.error)) return;
    // index.csv may hold absolute server paths; the file is looked up by name in its folder.
    const path = inside(root, rel.startsWith('/') ? basename(rel) : rel);
    if (!path) return;
    const entry: MediaEntry = {
      path,
      url: str(m.url),
      mimeType: str(m.mimeType),
      fileName: str(m.fileName),
    };
    const mid = str(m.messageId) ?? str(m.messageid);
    if (mid) byMessage.set(mid, [...(byMessage.get(mid) ?? []), entry]);
    if (entry.url) byUrl.set(entry.url, entry);
  };
  for (const r of await readAll(sources(base, 'media')))
    if (typeof r === 'object' && r !== null) addEntry(dir, r as Obj);
  const mediaDir = o.mediaDir ? resolve(o.mediaDir) : join(dir, 'media');
  if (existsSync(join(mediaDir, 'index.csv')))
    for (const r of csvRecords(await readFile(join(mediaDir, 'index.csv'), 'utf8')))
      addEntry(mediaDir, r);
  // <messageId>-1 before <messageId>-2.
  for (const list of byMessage.values()) list.sort((a, b) => a.path.localeCompare(b.path));

  // Respond.io staff → FlyDesk users: the mapping file, else the same email in both. Respond.io
  // user ids are turned into emails with users.json or the Conversations export.
  const idToEmail = new Map([
    ...source.userEmails,
    ...mapUsers(await readAll(sources(base, 'users'))),
  ]);
  const mapping = o.assigneesFile
    ? await readAssignees(o.assigneesFile)
    : new Map<string, string>();
  const people = await prisma.user.findMany({
    where: { organizationId: account.organizationId, deletedAt: null },
    select: { id: true, email: true, loginId: true, displayName: true, status: true },
  });
  const byLogin = new Map<string, string>();
  for (const u of people) {
    if (u.email) byLogin.set(u.email.toLowerCase(), u.id);
    if (u.loginId) byLogin.set(u.loginId.toLowerCase(), u.id);
  }
  for (const [from, to] of mapping)
    if (!byLogin.has(to)) o.log(`Mapping file: no FlyDesk user "${to}" (for ${from}).`);
  // A display name matching exactly one active colleague also counts.
  const byName = new Map<string, string | null>();
  for (const u of people) {
    if (u.status !== 'active') continue;
    const k = u.displayName.trim().toLowerCase();
    byName.set(k, byName.has(k) ? null : u.id);
  }
  const unmatched = new Map<string, number>();
  /** A Respond.io email, user id or name → a FlyDesk user id, or null when nobody matches. */
  const staffFor = (ref: string | undefined): string | null => {
    const r = ref?.trim().toLowerCase();
    if (!r) return null;
    const email = /^\d+$/.test(r) ? idToEmail.get(r)?.toLowerCase() : r;
    const login = mapping.get(r) ?? (email ? mapping.get(email) : undefined);
    const id =
      (login ? byLogin.get(login) : undefined) ??
      (email?.includes('@') ? byLogin.get(email) : undefined) ??
      byName.get(r) ??
      null;
    if (id) totals.staffMatched++;
    else {
      totals.staffUnmatched++;
      const label = email && email !== r ? `${r} (${email})` : r;
      unmatched.set(label, (unmatched.get(label) ?? 0) + 1);
    }
    return id;
  };
  const notesOf = new Map<string, CsvConversation[]>();
  for (const c of source.conversations)
    if (c.contactId && c.summary)
      notesOf.set(c.contactId, [...(notesOf.get(c.contactId) ?? []), c]);
  const notesWithoutContact = source.conversations.filter((c) => c.summary && !c.contactId).length;
  if (notesWithoutContact)
    o.log(`${String(notesWithoutContact)} closing notes name no contact and are left out.`);

  const seenContacts = new Set<string>();

  const handleContact = async (c: RioContact) => {
    const rawMessages = await source.messages(c.id);
    const report: ContactReport = {
      respondioId: c.id,
      phone: c.waId ? `+${c.waId}` : '',
      name: c.name ?? '',
      exported: 0,
      imported: 0,
      alreadyThere: 0,
      inFlyDesk: 0,
      files: 0,
      filesSaved: 0,
      first: '',
      last: '',
      note: '',
    };
    reports.push(report);
    totals.messagesRead += rawMessages.length;

    const messages: (RioMessage & { at: Date; raw: unknown; late: boolean })[] = [];
    for (const raw of rawMessages) {
      const m = mapMessage(raw);
      if (!m) continue;
      const ch = m.channelId ?? 'unknown';
      totals.channelsSeen[ch] = (totals.channelsSeen[ch] ?? 0) + 1;
      if (o.channelIds.size && !o.channelIds.has(ch)) {
        totals.messagesOtherChannel++;
        continue;
      }
      if (!m.at) {
        totals.messagesWithoutTime++;
        continue;
      }
      const late = !!o.until && m.direction === 'inbound' && m.at >= o.until;
      if (late) totals.messagesAfterUntil++;
      messages.push({ ...m, at: m.at, raw, late });
    }
    messages.sort((a, b) => a.at.getTime() - b.at.getTime());
    report.exported = messages.length;
    report.files = messages.filter((m) => m.media).length;
    report.first = messages[0]?.at.toISOString() ?? '';
    report.last = messages.at(-1)?.at.toISOString() ?? '';

    if (!c.waId) {
      totals.contactsWithoutPhone++;
      totals.messagesOfSkippedContacts += messages.length;
      report.note = 'No WhatsApp phone number; not imported.';
      return;
    }
    const assigneeId = staffFor(c.assigneeEmail ?? c.assigneeName);
    const senders = new Map<string, string | null>();
    for (const m of messages)
      if (m.direction === 'outbound' && m.senderUserId && !senders.has(m.senderUserId))
        senders.set(m.senderUserId, staffFor(m.senderUserId));
    const notes = notesOf.get(c.id) ?? [];
    if (o.dryRun) return;

    // The contact: an existing WhatsApp identity with this number wins and is left unchanged.
    const identity = await prisma.contactIdentity.findFirst({
      where: { organizationId: account.organizationId, channel: 'whatsapp', waId: c.waId },
      orderBy: { createdAt: 'asc' },
    });
    let contactId = identity?.contactId;
    if (contactId) totals.contactsMatched++;
    else {
      const created = await prisma.contact.create({
        data: {
          organizationId: account.organizationId,
          branchId: account.branchId,
          displayName: c.name ?? `+${c.waId}`,
          ...(c.language ? { preferredLanguage: c.language } : {}),
          ...(c.createdAt ? { createdAt: c.createdAt } : {}),
          identities: {
            create: {
              organizationId: account.organizationId,
              channel: 'whatsapp',
              waId: c.waId,
              phoneE164: `+${c.waId}`,
            },
          },
        },
      });
      contactId = created.id;
      totals.contactsCreated++;
    }

    let conversation = await prisma.conversation.findUnique({
      where: { channelAccountId_contactId: { channelAccountId: account.id, contactId } },
    });
    if (!conversation) {
      conversation = await prisma.conversation.create({
        data: {
          organizationId: account.organizationId,
          branchId: account.branchId,
          channelAccountId: account.id,
          contactId,
          departmentId: account.departmentId,
          status: c.open ? 'open' : 'resolved',
          assigneeId,
          createdAt: messages[0]?.at ?? c.createdAt ?? new Date(),
        },
      });
      totals.chatsCreated++;
    }
    const conversationId = conversation.id;

    const keysOf = (m: RioMessage) => [
      ...(m.channelMessageId ? [m.channelMessageId] : []),
      REF_PREFIX + m.id,
    ];
    let newest: (typeof messages)[number] | undefined;
    let newestInbound: Date | undefined;
    const pairedLive = new Set<string>();
    for (const m of messages) {
      const keys = keysOf(m);
      const known = await prisma.messageRef.findFirst({
        where: { channelAccountId: account.id, externalId: { in: keys } },
        select: { messageId: true },
      });
      if (known) {
        report.alreadyThere++;
        totals.messagesAlreadyThere++;
        continue;
      }
      if (m.late) {
        // FlyDesk may have this customer message from WhatsApp itself: pair it with that copy.
        const live = await prisma.message.findMany({
          where: {
            conversationId,
            direction: 'inbound',
            type: m.content.kind,
            createdAt: {
              gte: new Date(m.at.getTime() - LATE_MATCH_MS),
              lte: new Date(m.at.getTime() + LATE_MATCH_MS),
            },
          },
          select: { id: true, createdAt: true, content: true, raw: true },
          orderBy: { createdAt: 'asc' },
        });
        const taken = live.length
          ? await prisma.messageRef.findMany({
              where: {
                messageId: { in: live.map((x) => x.id) },
                externalId: { startsWith: REF_PREFIX },
              },
              select: { messageId: true },
            })
          : [];
        for (const t of taken) pairedLive.add(t.messageId);
        const body = bodyOf(m.content);
        const twin = live
          .filter(
            (x) =>
              !pairedLive.has(x.id) &&
              (x.raw as { source?: unknown } | null)?.source !== 'respondio' &&
              bodyOf(x.content) === body,
          )
          .sort(
            (a, b) =>
              Math.abs(a.createdAt.getTime() - m.at.getTime()) -
              Math.abs(b.createdAt.getTime() - m.at.getTime()),
          )[0];
        if (twin) {
          pairedLive.add(twin.id);
          await prisma.messageRef.create({
            data: {
              channelAccountId: account.id,
              externalId: REF_PREFIX + m.id,
              messageId: twin.id,
              messageCreatedAt: twin.createdAt,
              conversationId,
            },
          });
          report.alreadyThere++;
          totals.messagesAfterCutoff++;
          continue;
        }
        totals.messagesAfterCutoffAdded++;
      }
      const file = m.media ? await saveFile(o, m, byMessage, byUrl) : null;
      if (file?.state === 'stored') {
        totals.filesSaved++;
        report.filesSaved++;
      } else if (file?.state === 'blocked') totals.filesBlocked++;
      else if (file) totals.filesMissing++;

      const sentByUserId =
        m.direction === 'outbound' && m.senderUserId ? (senders.get(m.senderUserId) ?? null) : null;
      await prisma.$transaction(async (tx) => {
        const message = await tx.message.create({
          data: {
            createdAt: m.at,
            organizationId: account.organizationId,
            conversationId,
            direction: m.direction,
            type: m.content.kind,
            externalId: m.channelMessageId ?? null,
            status: m.status,
            content: m.content,
            raw: { source: 'respondio', item: m.raw } as Prisma.InputJsonValue,
            sentByUserId,
            sentAt: m.sentAt ?? m.at,
            deliveredAt: m.deliveredAt ?? null,
            readAt: m.readAt ?? null,
            ...(m.failure ? { error: { message: m.failure } } : {}),
          },
        });
        for (const externalId of keys)
          await tx.messageRef.create({
            data: {
              channelAccountId: account.id,
              externalId,
              messageId: message.id,
              messageCreatedAt: m.at,
              conversationId,
            },
          });
        if (m.media && file) {
          await tx.attachment.create({
            data: {
              id: file.id,
              organizationId: account.organizationId,
              messageId: message.id,
              messageCreatedAt: m.at,
              conversationId,
              kind: m.media.kind,
              mimeType: file.mimeType ?? null,
              fileName: m.media.fileName ?? null,
              ...(file.state === 'stored'
                ? {
                    status: 'stored' as const,
                    storageKey: file.key,
                    fileSize: file.size,
                    sha256: file.sha256,
                  }
                : { status: 'failed' as const, error: file.error }),
            },
          });
        }
      });
      report.imported++;
      totals.messagesImported++;
      newest = m;
      if (m.direction === 'inbound') newestInbound = m.at;
    }

    if (newest) {
      const fresh = await prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
      const later = !fresh.lastMessageAt || newest.at >= fresh.lastMessageAt;
      await prisma.conversation.update({
        where: { id: conversationId },
        data: {
          ...(later
            ? {
                lastMessageAt: newest.at,
                lastMessagePreview: previewOf(newest.content),
                lastMessageDir: newest.direction,
                lastMessageKind: newest.content.kind,
              }
            : {}),
          ...(newestInbound && (!fresh.lastInboundAt || newestInbound > fresh.lastInboundAt)
            ? { lastInboundAt: newestInbound }
            : {}),
          version: { increment: 1 },
        },
      });
    }

    // Closing notes: shown in the chat where the chat was closed; they do not change its preview.
    for (const n of notes) {
      const at = n.closedAt ? new Date(n.closedAt) : (messages.at(-1)?.at ?? null);
      if (!at || Number.isNaN(at.getTime())) continue;
      const externalId = `${NOTE_PREFIX}${n.id ?? `${c.id}@${at.toISOString()}`}`;
      const known = await prisma.messageRef.findFirst({
        where: { channelAccountId: account.id, externalId },
        select: { messageId: true },
      });
      if (known) continue;
      const by = staffFor(n.closedById);
      await prisma.$transaction(async (tx) => {
        const message = await tx.message.create({
          data: {
            createdAt: at,
            organizationId: account.organizationId,
            conversationId,
            direction: 'outbound',
            type: 'system',
            status: 'sent',
            content: { kind: 'system', body: `Closing note: ${n.summary ?? ''}` },
            raw: { source: 'respondio', conversation: { ...n } },
            sentByUserId: by,
            sentAt: at,
          },
        });
        await tx.messageRef.create({
          data: {
            channelAccountId: account.id,
            externalId,
            messageId: message.id,
            messageCreatedAt: at,
            conversationId,
          },
        });
      });
      totals.notesImported++;
    }

    // Reconciliation: every exported message must now be findable in FlyDesk.
    const refs = await prisma.messageRef.findMany({
      where: { channelAccountId: account.id, externalId: { in: messages.flatMap(keysOf) } },
      select: { externalId: true },
    });
    const have = new Set(refs.map((r) => r.externalId));
    report.inFlyDesk = messages.filter((m) => keysOf(m).some((k) => have.has(k))).length;
    totals.unreconciled += report.exported - report.inFlyDesk;
  };

  for await (const raw of source.contacts()) {
    const c = mapContact(raw);
    if (!c || seenContacts.has(c.id)) continue;
    seenContacts.add(c.id);
    totals.contactsRead++;
    await handleContact(c);
    if (totals.contactsRead % 100 === 0)
      o.log(
        `${String(totals.contactsRead)} contacts, ${String(totals.messagesImported)} messages so far`,
      );
  }

  // Messages of contacts the contact list did not have: reported, never guessed.
  for (const id of source.messageContactIds()) {
    if (seenContacts.has(id)) continue;
    seenContacts.add(id);
    const n = (await source.messages(id)).length;
    totals.messagesRead += n;
    totals.messagesOfSkippedContacts += n;
    reports.push({
      respondioId: id,
      phone: '',
      name: '',
      exported: n,
      imported: 0,
      alreadyThere: 0,
      inFlyDesk: 0,
      files: 0,
      filesSaved: 0,
      first: '',
      last: '',
      note: 'Messages without a contact record; not imported.',
    });
  }

  if (unmatched.size)
    o.log(
      `Not matched to a FlyDesk user (add them to the --assignees file): ${[...unmatched]
        .sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `${k} ×${String(n)}`)
        .join(', ')}`,
    );
  if (!o.dryRun) {
    await prisma.$transaction(async (tx) => {
      await appendAudit(tx, {
        organizationId: account.organizationId,
        action: 'inbox.imported_respondio',
        actorType: 'system',
        entityType: 'channel_account',
        entityId: account.id,
        metadata: { ...totals, via: 'cli' },
      });
    });
  }
  return { totals, contacts: reports };
}

type SavedFile =
  | {
      id: string;
      state: 'stored';
      key: string;
      size: number;
      sha256: string;
      mimeType: string | undefined;
    }
  | { id: string; state: 'missing' | 'blocked'; error: string; mimeType: string | undefined };

/** Downloads a file from its Respond.io link while the account is still active. */
async function fetchFile(
  url: string,
): Promise<{ bytes: Uint8Array; mimeType: string | undefined } | string> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) return `Respond.io no longer has this file (HTTP ${String(res.status)}).`;
    if (Number(res.headers.get('content-length') ?? 0) > MAX_MEDIA_BYTES)
      return 'This file is too large to keep.';
    const type = res.headers.get('content-type')?.split(';')[0]?.trim();
    return {
      bytes: new Uint8Array(await res.arrayBuffer()),
      mimeType: type && type !== 'application/octet-stream' ? type : undefined,
    };
  } catch (e) {
    return `Could not download this file from Respond.io: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function saveFile(
  o: RespondIoImportOptions,
  m: RioMessage,
  byMessage: Map<string, MediaEntry[]>,
  byUrl: Map<string, MediaEntry>,
): Promise<SavedFile> {
  const id = uuidv7();
  const media = m.media;
  const entry =
    (media?.url ? byUrl.get(media.url) : undefined) ?? byMessage.get(m.id)?.[0] ?? undefined;
  let mimeType = media?.mimeType ?? entry?.mimeType;
  const missing = (error: string): SavedFile => ({ id, state: 'missing', error, mimeType });
  if (!o.store) return missing('File storage is not configured.');
  const path = entry?.path ?? null;
  let bytes: Uint8Array;
  if (path && existsSync(path)) bytes = new Uint8Array(await readFile(path));
  else if (o.fetchFiles && media?.url?.startsWith('https://')) {
    const fetched = await fetchFile(media.url);
    if (typeof fetched === 'string') return missing(fetched);
    bytes = fetched.bytes;
    mimeType ??= fetched.mimeType;
  } else return missing('This file was not in the Respond.io export.');
  if (bytes.byteLength > MAX_MEDIA_BYTES) return missing('This file is too large to keep.');
  if (o.clamav) {
    const scan = await scanWithClamd(o.clamav.host, o.clamav.port, bytes);
    if (!scan.clean)
      return {
        id,
        state: 'blocked',
        error: `Blocked: the virus scanner found ${scan.signature}.`,
        mimeType,
      };
  }
  const type = mimeType ?? 'application/octet-stream';
  const key = mediaKey(o.account.organizationId, id, m.at ?? new Date());
  await o.store.put(key, bytes, type);
  return {
    id,
    state: 'stored',
    key,
    size: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    mimeType: type,
  };
}
