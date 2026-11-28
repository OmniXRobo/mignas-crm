/**
 * Reads the text file of WhatsApp's "Export chat" (ADR 0035), so chats older than Meta's 180-day
 * history import can be brought in. The format is not documented by Meta and differs by phone and
 * language; these are the shapes WhatsApp writes:
 *
 *   iPhone:  [28/11/2026, 14:05:12] Sara: Hello            ("[...]" and seconds)
 *   Android: 28/11/2026, 14:05 - Sara: Hello                (" - " after the time)
 *            11/28/26, 2:05 PM - Sara: Hello                (US order, 12-hour clock)
 *
 * Lines that do not start with a date continue the previous message. Lines with a date but no
 * "Name: " are WhatsApp's own notes (encryption notice, "X changed the subject") and are skipped.
 * Attached files appear as `<attached: NAME>` (iPhone) or `NAME (file attached)` (Android); "<Media
 * omitted>" means the export was made without media.
 */

export interface ExportLine {
  /** Local wall-clock time as written in the file (no time zone). */
  local: { y: number; mo: number; d: number; h: number; mi: number; s: number };
  sender: string;
  text: string;
  /** File name inside the export's zip, when the line is an attachment. */
  attachment: string | null;
  /** The export was made without media and this was a photo, video or file. */
  mediaOmitted: boolean;
}

export interface ParsedExport {
  lines: ExportLine[];
  /** Senders in order of first appearance. */
  participants: string[];
}

// Invisible marks WhatsApp puts around names and attachments (LRM, RLM, BOM, narrow spaces).
const INVISIBLE = /[\u200e\u200f\u202a-\u202e\ufeff]/g;
const SPACES = /[\u00a0\u2007\u202f]/g;

const HEADER =
  /^\[?(\d{1,4})[./-](\d{1,2})[./-](\d{1,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([AaPp]\.?\s?[Mm]\.?)?\]?\s*(?:-\s+)?(.*)$/;

interface RawLine {
  a: number;
  b: number;
  c: number;
  h: number;
  mi: number;
  s: number;
  ampm: string | null;
  rest: string;
}

function header(line: string): RawLine | null {
  const m = HEADER.exec(line);
  if (!m) return null;
  const [, a, b, c, h, mi, s, ampm, rest] = m;
  return {
    a: Number(a),
    b: Number(b),
    c: Number(c),
    h: Number(h),
    mi: Number(mi),
    s: s ? Number(s) : 0,
    ampm: ampm ? ampm.replace(/[.\s]/g, '').toLowerCase() : null,
    rest: rest ?? '',
  };
}

/** Day-first unless the file shows otherwise (a first number above 12 can only be a day). */
function dateOrder(raws: RawLine[]): 'dmy' | 'mdy' | 'ymd' {
  if (raws.some((r) => r.a > 31)) return 'ymd';
  if (raws.some((r) => r.a > 12)) return 'dmy';
  if (raws.some((r) => r.b > 12)) return 'mdy';
  return 'dmy';
}

const ATTACHED_IOS = /^<attached:\s*(.+?)>$/i;
const ATTACHED_ANDROID = /^(.+?\.[A-Za-z0-9]{2,5})\s+\(file attached\)$/i;
const OMITTED =
  /^<?(media omitted|image omitted|video omitted|audio omitted|document omitted|sticker omitted|gif omitted)>?$/i;

export function parseWhatsAppExport(text: string): ParsedExport {
  const rows = text.replace(/\r\n?/g, '\n').split('\n');
  const raws: { raw: RawLine; extra: string[]; note: boolean }[] = [];
  for (const row of rows) {
    const clean = row.replace(INVISIBLE, '').replace(SPACES, ' ');
    const h = header(clean);
    if (h) {
      // iPhone marks its own notes (encryption notice, "joined", "deleted") with a left-to-right
      // mark right after "Name: ". Attachments carry it too, so those are kept.
      const note = /:\s\u200e(?!<attached:|[\w ]*omitted)/i.test(row);
      raws.push({ raw: h, extra: [], note });
    } else if (raws.length) raws.at(-1)?.extra.push(clean);
  }
  const order = dateOrder(raws.map((r) => r.raw));
  const lines: ExportLine[] = [];
  const participants: string[] = [];
  for (const { raw, extra, note } of raws) {
    const colon = raw.rest.indexOf(': ');
    // No "Name: " means one of WhatsApp's own notes.
    if (colon <= 0 || note) continue;
    const sender = raw.rest.slice(0, colon).trim();
    const body = [raw.rest.slice(colon + 2), ...extra].join('\n').trim();
    const [d, mo, yy] =
      order === 'dmy'
        ? [raw.a, raw.b, raw.c]
        : order === 'mdy'
          ? [raw.b, raw.a, raw.c]
          : [raw.c, raw.b, raw.a];
    const y = yy < 100 ? yy + 2000 : yy;
    let h = raw.h;
    if (raw.ampm === 'pm' && h < 12) h += 12;
    if (raw.ampm === 'am' && h === 12) h = 0;
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || raw.mi > 59) continue;
    const ios = ATTACHED_IOS.exec(body);
    const android = ios ? null : ATTACHED_ANDROID.exec(body.split('\n')[0] ?? '');
    const attachment = (ios?.[1] ?? android?.[1] ?? null)?.trim() ?? null;
    // An Android attachment can carry a caption on the next line.
    const caption = android ? body.split('\n').slice(1).join('\n').trim() : '';
    if (!participants.includes(sender)) participants.push(sender);
    lines.push({
      local: { y, mo, d, h, mi: raw.mi, s: raw.s },
      sender,
      text: attachment ? caption : body,
      attachment,
      mediaOmitted: !attachment && OMITTED.test(body),
    });
  }
  return { lines, participants };
}

/**
 * The UTC moment of a wall-clock time in an IANA time zone (the phone's, i.e. the company's).
 * Uses the zone's offset at that moment, so daylight saving is handled.
 */
export function zonedToUtc(local: ExportLine['local'], timeZone: string): Date {
  const guess = Date.UTC(local.y, local.mo - 1, local.d, local.h, local.mi, local.s);
  const offset = (at: number) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(new Date(at));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    return (
      Date.UTC(
        get('year'),
        get('month') - 1,
        get('day'),
        get('hour'),
        get('minute'),
        get('second'),
      ) - at
    );
  };
  const first = guess - offset(guess);
  return new Date(guess - offset(first));
}

/** What kind of attachment a file name is, by its extension. */
export function attachmentKind(fileName: string): {
  kind: 'image' | 'video' | 'audio' | 'document' | 'sticker';
  mimeType: string;
} {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  const map: Record<
    string,
    { kind: 'image' | 'video' | 'audio' | 'document' | 'sticker'; mimeType: string }
  > = {
    jpg: { kind: 'image', mimeType: 'image/jpeg' },
    jpeg: { kind: 'image', mimeType: 'image/jpeg' },
    png: { kind: 'image', mimeType: 'image/png' },
    heic: { kind: 'image', mimeType: 'image/heic' },
    webp: { kind: 'sticker', mimeType: 'image/webp' },
    gif: { kind: 'image', mimeType: 'image/gif' },
    mp4: { kind: 'video', mimeType: 'video/mp4' },
    mov: { kind: 'video', mimeType: 'video/quicktime' },
    '3gp': { kind: 'video', mimeType: 'video/3gpp' },
    opus: { kind: 'audio', mimeType: 'audio/ogg' },
    ogg: { kind: 'audio', mimeType: 'audio/ogg' },
    m4a: { kind: 'audio', mimeType: 'audio/mp4' },
    mp3: { kind: 'audio', mimeType: 'audio/mpeg' },
    aac: { kind: 'audio', mimeType: 'audio/aac' },
    pdf: { kind: 'document', mimeType: 'application/pdf' },
    vcf: { kind: 'document', mimeType: 'text/vcard' },
  };
  return map[ext] ?? { kind: 'document', mimeType: 'application/octet-stream' };
}
