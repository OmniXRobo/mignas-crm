/**
 * Respond.io's built-in Data export (Settings > Data export: Contacts, Messages) as CSV. Each row
 * is turned into the same shape as the API v2 objects, so one mapper serves both. Columns are
 * found by name, ignoring case, spaces and punctuation, so small header changes still work.
 */

type Obj = Record<string, unknown>;

/** RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  const s = text.replace(/^\u{FEFF}/u, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (quoted) {
      if (ch === '"' && s.charAt(i + 1) === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s.charAt(i + 1) === '\n') i++;
      row.push(cur);
      cur = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cur += ch;
  }
  row.push(cur);
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

/**
 * The Data export writes local times without an offset ("2026-09-05 14:38"). Reads them in the
 * given time zone and returns an ISO time; values that carry an offset are left as they are.
 */
export function zonedTime(value: string | undefined, timeZone: string): string | undefined {
  if (!value) return undefined;
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?$/.exec(value.trim());
  if (!m) return value;
  const [y, mo, d, h, mi, se] = m.slice(1).map((x) => (x ? Number(x) : 0)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, se);
  // The zone's offset at that moment, found by formatting the UTC guess in the zone.
  const offsetAt = (t: number) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(t));
    const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - t;
  };
  let t = asUtc - offsetAt(asUtc);
  t = asUtc - offsetAt(t);
  return new Date(t).toISOString();
}

const key = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Rows as objects keyed by normalised header ("Contact ID" → "contactid"). */
export function csvRecords(text: string): Record<string, string>[] {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  const keys = header.map(key);
  return rows.map((r) => {
    const o: Record<string, string> = {};
    keys.forEach((k, i) => {
      const v = (r[i] ?? '').trim();
      if (k && v && !(k in o)) o[k] = v;
    });
    return o;
  });
}

const pick = (r: Record<string, string>, ...names: string[]) => {
  for (const n of names) {
    const v = r[key(n)];
    if (v) return v;
  }
  return undefined;
};

/** Which export a file holds, from its columns. */
export function csvKind(
  r: Record<string, string> | undefined,
): 'contacts' | 'messages' | 'conversations' | null {
  if (!r) return null;
  if (pick(r, 'Conversation ID', 'Opened By', 'Closing Note Summary', 'Opened At'))
    return 'conversations';
  if (pick(r, 'Message ID') ?? pick(r, 'Message Type', 'Content Type')) return 'messages';
  if (pick(r, 'Contact ID', 'ID') && (pick(r, 'Phone', 'Phone Number') ?? pick(r, 'First Name')))
    return 'contacts';
  return null;
}

export function csvContact(r: Record<string, string>, timeZone = 'UTC'): Obj {
  const assignee = pick(r, 'Assignee Email', 'Assignee', 'Assigned To');
  return {
    id: pick(r, 'Contact ID', 'ID'),
    firstName: pick(r, 'First Name', 'FirstName'),
    lastName: pick(r, 'Last Name', 'LastName'),
    name: pick(r, 'Name', 'Full Name'),
    phone: pick(r, 'Phone', 'Phone Number', 'PhoneNumber', 'Mobile'),
    email: pick(r, 'Email', 'Email Address'),
    language: pick(r, 'Language'),
    status: pick(r, 'Conversation Status', 'Status'),
    assignee: assignee
      ? assignee.includes('@')
        ? { email: assignee }
        : { name: assignee }
      : undefined,
    created_at: zonedTime(
      pick(r, 'Date Time Created', 'Created At', 'Date Created', 'Created On', 'Created'),
      timeZone,
    ),
  };
}

/** Message export cells: content may be plain text, a URL, or the API's JSON message object. */
export function csvMessage(
  r: Record<string, string>,
  timeZone = 'UTC',
): Obj & { contactId: string | undefined } {
  const senderType = (pick(r, 'Sender Type', 'Sender', 'From') ?? '').toLowerCase();
  const traffic =
    pick(r, 'Traffic', 'Direction') ??
    (senderType ? (senderType.includes('contact') ? 'incoming' : 'outgoing') : undefined);
  const type = (pick(r, 'Content Type', 'Message Type', 'Type') ?? 'text').toLowerCase();
  const content = pick(r, 'Content', 'Message', 'Text', 'Body') ?? '';
  let message: Obj = { type: 'text', text: content };
  if (content.startsWith('{')) {
    try {
      const parsed = JSON.parse(content) as unknown;
      if (typeof parsed === 'object' && parsed !== null) message = parsed as Obj;
    } catch {
      // Plain text that happens to start with a brace.
    }
  } else if (/^https?:\/\/\S+$/.test(content) && type !== 'text') {
    const kind = ['image', 'video', 'audio', 'file', 'sticker'].find((k) => type.includes(k));
    message = { type: 'attachment', attachment: { type: kind ?? 'file', url: content } };
  } else if (type !== 'text' && !content) message = { type };
  const at = zonedTime(
    pick(r, 'Date & Time', 'Date Time', 'DateTime', 'Timestamp', 'Created At', 'Date'),
    timeZone,
  );
  const userId = senderType.includes('user') ? pick(r, 'Sender ID') : undefined;
  return {
    messageId: pick(r, 'Message ID'),
    channelMessageId: pick(r, 'Channel Message ID'),
    contactId: pick(r, 'Contact ID'),
    channelId: pick(r, 'Channel ID'),
    traffic,
    timestamp: at,
    sender: { source: senderType || undefined, userId },
    message,
    status: pick(r, 'Status') ? [{ value: pick(r, 'Status'), timestamp: at }] : [],
  };
}

const looksLikeTime = (v: string) => /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d/.test(v);

/** The first column whose name has all the given words and whose value is a time. */
function timeWith(r: Record<string, string>, ...words: string[]): string | undefined {
  for (const [k, v] of Object.entries(r))
    if (words.every((w) => k.includes(w)) && looksLikeTime(v)) return v;
  return undefined;
}

export interface CsvConversation {
  id: string | undefined;
  contactId: string | undefined;
  /** Respond.io user ids (numbers) of the person holding, first holding and closing the chat. */
  assigneeId: string | undefined;
  closedById: string | undefined;
  summary: string | undefined;
  openedAt: string | undefined;
  closedAt: string | undefined;
}

/** One row of the Conversations export: who held a chat and the note left on closing it. */
export function csvConversation(r: Record<string, string>, timeZone = 'UTC'): CsvConversation {
  return {
    id: pick(r, 'Conversation ID', 'ID'),
    contactId: pick(r, 'Contact ID'),
    assigneeId: pick(r, 'Assignee', 'Last Assignee', 'Assignee ID'),
    closedById: pick(r, 'Closed By', 'Closed By ID'),
    summary: pick(r, 'Closing Note Summary', 'Closing Note'),
    openedAt: zonedTime(timeWith(r, 'opened') ?? timeWith(r, 'open'), timeZone),
    closedAt: zonedTime(timeWith(r, 'closed') ?? timeWith(r, 'resolved'), timeZone),
  };
}
