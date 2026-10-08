import type { MediaKind, MessageContent } from '@flydesk/shared';

/**
 * Turns Respond.io API v2 records (contact list items and contact message list items) into
 * FlyDesk shapes. Respond.io's field names are read defensively: anything missing or unexpected
 * keeps the message visible as "unsupported" and the raw object is stored beside it (ADR 0026).
 */

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined;
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

/** Unix seconds, unix milliseconds or an ISO string. */
export function toDate(v: unknown): Date | undefined {
  const n = num(v);
  if (n !== undefined && n > 0) return new Date(n < 1e12 ? n * 1000 : n);
  if (typeof v === 'string' && v.trim()) {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return undefined;
}

/** WhatsApp id (digits with country code) from a stored phone such as "+1 (555) 010-0123". */
export function waIdFromPhone(phone: unknown): string | undefined {
  const s = str(phone);
  if (!s) return undefined;
  const digits = s.replace(/^00/, '').replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15 ? digits : undefined;
}

export interface RioContact {
  id: string;
  name: string | undefined;
  waId: string | undefined;
  email: string | undefined;
  language: string | undefined;
  /** Respond.io's conversation state for the contact ("open" or "close"). */
  open: boolean;
  assigneeEmail: string | undefined;
  /** When Respond.io gives a name instead of an email (Data export). */
  assigneeName: string | undefined;
  createdAt: Date | undefined;
}

export function mapContact(raw: unknown): RioContact | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id);
  if (!id) return null;
  const first = str(raw.firstName) ?? str(raw.first_name);
  const last = str(raw.lastName) ?? str(raw.last_name);
  const name = [first, last].filter(Boolean).join(' ') || str(raw.name);
  const assignee = isObj(raw.assignee) ? raw.assignee : undefined;
  const status = str(raw.status)?.toLowerCase();
  return {
    id,
    name,
    waId: waIdFromPhone(raw.phone),
    email: str(raw.email)?.toLowerCase(),
    language: str(raw.language),
    open: status === 'open',
    assigneeEmail: str(assignee?.email)?.toLowerCase(),
    assigneeName: str(assignee?.name) ?? str(assignee?.firstName),
    createdAt: toDate(raw.created_at ?? raw.createdAt),
  };
}

export type RioStatus = 'received' | 'queued' | 'sent' | 'delivered' | 'read' | 'failed';

export interface RioMessage {
  id: string;
  /** The channel's own id, the WhatsApp wamid for WhatsApp messages. */
  channelMessageId: string | undefined;
  channelId: string | undefined;
  direction: 'inbound' | 'outbound';
  at: Date | undefined;
  status: RioStatus;
  sentAt: Date | undefined;
  deliveredAt: Date | undefined;
  readAt: Date | undefined;
  /** Who sent an outgoing message: a Respond.io user id, or a source such as "workflow". */
  senderUserId: string | undefined;
  senderSource: string | undefined;
  content: MessageContent;
  /** The file to re-host, when the message carries one. */
  media: { kind: MediaKind; url: string | undefined; mimeType?: string; fileName?: string } | null;
  failure: string | undefined;
}

const STATUS_RANK: Record<string, number> = {
  pending: 0,
  queued: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 4,
};

function mediaKindOf(type: string | undefined, mime: string | undefined): MediaKind {
  const t = (type ?? '').toLowerCase();
  if (t === 'image' || t === 'video' || t === 'audio' || t === 'sticker') return t;
  const m = (mime ?? '').toLowerCase();
  if (m === 'image/webp' && t === 'sticker') return 'sticker';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return 'document';
}

function templateText(
  tpl: Obj,
): Pick<Extract<MessageContent, { kind: 'template' }>, 'header' | 'body' | 'footer' | 'buttons'> {
  const out: { header?: string; body?: string; footer?: string; buttons?: string[] } = {};
  const comps = Array.isArray(tpl.components) ? tpl.components.filter(isObj) : [];
  for (const c of comps) {
    const type = str(c.type)?.toLowerCase();
    const text = str(c.text);
    if (type === 'header' && text) out.header = text;
    else if (type === 'body' && text) out.body = text;
    else if (type === 'footer' && text) out.footer = text;
    else if ((type === 'buttons' || type === 'button') && Array.isArray(c.buttons)) {
      const labels = c.buttons.filter(isObj).flatMap((b) => str(b.text) ?? []);
      if (labels.length) out.buttons = labels;
    }
  }
  // The Data export's components often carry only text, with no type: that text is the message.
  if (!out.body) {
    const texts = comps.flatMap((c) => (str(c.type) ? [] : (str(c.text) ?? [])));
    if (texts.length) out.body = texts.join('\n');
  }
  return out;
}

/** The message body Respond.io calls `message` ({ type, text, attachment, location, ... }). */
function mapBody(body: Obj): { content: MessageContent; media: RioMessage['media'] } {
  const type = str(body.type)?.toLowerCase() ?? 'unknown';
  const text = str(body.text);
  if (type === 'text' && text) return { content: { kind: 'text', body: text }, media: null };

  const att = isObj(body.attachment) ? body.attachment : undefined;
  if (att) {
    const mimeType = str(att.mimeType) ?? str(att.mime_type);
    const fileName = str(att.fileName) ?? str(att.filename) ?? str(att.name);
    const kind = mediaKindOf(str(att.type), mimeType);
    const caption = str(att.description) ?? str(att.caption) ?? text;
    return {
      content: {
        kind,
        ...(caption ? { caption } : {}),
        ...(fileName ? { fileName } : {}),
        ...(mimeType ? { mimeType } : {}),
      },
      media: {
        kind,
        url: str(att.url),
        ...(mimeType ? { mimeType } : {}),
        ...(fileName ? { fileName } : {}),
      },
    };
  }

  if (type === 'location') {
    const loc = isObj(body.location) ? body.location : body;
    const latitude = num(loc.latitude);
    const longitude = num(loc.longitude);
    if (latitude !== undefined && longitude !== undefined) {
      const name = str(loc.name);
      const address = str(loc.address);
      return {
        content: {
          kind: 'location',
          latitude,
          longitude,
          ...(name ? { name } : {}),
          ...(address ? { address } : {}),
        },
        media: null,
      };
    }
  }

  if (type === 'whatsapp_template' || type === 'template') {
    const tpl = isObj(body.template) ? body.template : body;
    const name = str(tpl.name) ?? 'template';
    const lang = isObj(tpl.language) ? str(tpl.language.code) : str(tpl.language);
    const language = str(tpl.languageCode) ?? lang ?? '';
    return { content: { kind: 'template', name, language, ...templateText(tpl) }, media: null };
  }

  // Quick replies, emails, custom payloads and the like: keep any words they carry.
  if (text) return { content: { kind: 'text', body: text }, media: null };
  return { content: { kind: 'unsupported', providerType: `respondio:${type}` }, media: null };
}

export function mapMessage(raw: unknown): RioMessage | null {
  if (!isObj(raw)) return null;
  const id = str(raw.messageId) ?? str(raw.id);
  if (!id) return null;
  const traffic = str(raw.traffic)?.toLowerCase();
  const direction = traffic === 'incoming' || traffic === 'inbound' ? 'inbound' : 'outbound';

  const statuses = (Array.isArray(raw.status) ? raw.status : isObj(raw.status) ? [raw.status] : [])
    .filter(isObj)
    .map((s) => ({ value: str(s.value)?.toLowerCase() ?? '', at: toDate(s.timestamp) }));
  const when = (v: string) => statuses.find((s) => s.value === v)?.at;
  const times = statuses.flatMap((s) => (s.at ? [s.at] : []));
  const first = times.length ? new Date(Math.min(...times.map((t) => t.getTime()))) : undefined;
  const at =
    toDate(raw.createdAt ?? raw.created_at ?? raw.timestamp) ?? first ?? when('sent') ?? undefined;

  let status: RioStatus = 'received';
  let failure: string | undefined;
  if (direction === 'outbound') {
    let best = -1;
    let value = 'sent';
    for (const s of statuses) {
      const rank = STATUS_RANK[s.value];
      if (rank !== undefined && rank > best) {
        best = rank;
        value = s.value;
      }
    }
    status = value === 'pending' || value === 'queued' ? 'sent' : (value as RioStatus);
    if (status === 'failed') {
      const raws = Array.isArray(raw.status) ? raw.status.filter(isObj) : [];
      const f = raws.find((s) => str(s.value)?.toLowerCase() === 'failed');
      failure = str(f?.message) ?? 'Not delivered (Respond.io).';
    }
  }

  const sender = isObj(raw.sender) ? raw.sender : undefined;
  const body = isObj(raw.message) ? raw.message : {};
  const { content, media } = mapBody(body);
  return {
    id,
    channelMessageId: str(raw.channelMessageId),
    channelId: str(raw.channelId),
    direction,
    at,
    status,
    sentAt: when('sent') ?? (direction === 'outbound' ? at : undefined),
    deliveredAt: when('delivered'),
    readAt: when('read'),
    senderUserId: str(sender?.userId) ?? str(sender?.id),
    senderSource: str(sender?.source)?.toLowerCase(),
    content,
    media,
    failure,
  };
}

/** Respond.io users ({ id, email, ... }) as id → lowercase email. */
export function mapUsers(raw: unknown): Map<string, string> {
  const list = Array.isArray(raw) ? raw : isObj(raw) && Array.isArray(raw.items) ? raw.items : [];
  const out = new Map<string, string>();
  for (const u of list) {
    if (!isObj(u)) continue;
    const id = str(u.id);
    const email = str(u.email)?.toLowerCase();
    if (id && email) out.set(id, email);
  }
  return out;
}
