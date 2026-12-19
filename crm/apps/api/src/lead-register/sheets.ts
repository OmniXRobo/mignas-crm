import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

/**
 * Spreadsheets for the lead register (ADR 0067): reads the first sheet of an .xlsx, .xls (Excel
 * 97–2003) or .csv file, and writes a plain .xlsx. Written here on top of fflate (already used for
 * WhatsApp exports) so uploaded files never pass through a large third-party parser.
 */

export type Cell = string | number | null;

export interface Sheet {
  /** Every row as read, the first is usually the headings. Trailing empty cells are trimmed. */
  rows: Cell[][];
  /** Excel's 1904 date system (old Mac files): date serials count from 1904-01-01. */
  date1904: boolean;
}

export type SheetKind = 'xlsx' | 'xls' | 'csv';

export class SheetError extends Error {}

const MAX_CELLS = 2_000_000;

export function sheetKind(fileName: string, head: Uint8Array): SheetKind | null {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase();
  const zip = head[0] === 0x50 && head[1] === 0x4b;
  const cfb = head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0;
  if (zip && (ext === 'xlsx' || ext === 'xlsm' || ext === 'xls' || ext === 'csv')) return 'xlsx';
  if (cfb) return 'xls';
  if (ext === 'csv' || ext === 'txt') return 'csv';
  if (ext === 'xlsx') return 'xlsx';
  return null;
}

export function readSheet(kind: SheetKind, data: Uint8Array): Sheet {
  const sheet = kind === 'xlsx' ? readXlsx(data) : kind === 'xls' ? readXls(data) : readCsv(data);
  return { ...sheet, rows: sheet.rows.map(trimRow) };
}

function trimRow(r: Cell[]): Cell[] {
  let n = r.length;
  while (n > 0 && isBlank(r[n - 1] ?? null)) n--;
  return Array.from(r.slice(0, n), (c) => c ?? null);
}

export function isBlank(c: Cell): boolean {
  return c === null || (typeof c === 'string' && c.trim() === '');
}

// ───────────── CSV ─────────────

function decodeText(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xfe)
    return new TextDecoder('utf-16le').decode(data.slice(2));
  if (data[0] === 0xfe && data[1] === 0xff)
    return new TextDecoder('utf-16be').decode(data.slice(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/^\uFEFF/, '');
  } catch {
    // Excel's "CSV" on Windows saves in the system code page.
    return new TextDecoder('windows-1252').decode(data);
  }
}

export function readCsv(data: Uint8Array): Sheet {
  const text = decodeText(data);
  const first = text.slice(0, Math.max(text.indexOf('\n'), 0) || text.length);
  const count = (ch: string) => first.split(ch).length - 1;
  const sep = [',', ';', '\t'].reduce((a, b) => (count(b) > count(a) ? b : a), ',');
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let cell = '';
  let quoted = false;
  let cells = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      cells += row.length;
      if (cells > MAX_CELLS) throw new SheetError('The file is too large.');
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return { rows: rows.map((r) => r.map((c) => (c === '' ? null : c))), date1904: false };
}

// ───────────── XLSX ─────────────

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function xmlText(s: string): string {
  return s
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code =
          e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000
          ? String.fromCodePoint(code)
          : '';
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/_x([0-9A-F]{4})_/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/** The text of a <si> or <is>: its <t> parts, leaving out phonetic hints. */
function runText(xml: string): string {
  const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  for (const m of clean.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += xmlText(m[1] ?? '');
  return out;
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  return m ? xmlText(m[1] ?? '') : null;
}

function colIndex(ref: string): number {
  const letters = /^([A-Z]+)/i.exec(ref)?.[1]?.toUpperCase() ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function readXlsx(data: Uint8Array): Sheet {
  let files: Record<string, Uint8Array>;
  try {
    let total = 0;
    files = unzipSync(data, {
      filter: (f) => {
        const want =
          f.name === 'xl/workbook.xml' ||
          f.name === 'xl/_rels/workbook.xml.rels' ||
          f.name === 'xl/sharedStrings.xml' ||
          f.name.startsWith('xl/worksheets/');
        total += want ? f.originalSize : 0;
        if (total > 200 * 1024 * 1024) throw new SheetError('The file is too large.');
        return want;
      },
    });
  } catch (e) {
    if (e instanceof SheetError) throw e;
    throw new SheetError('This is not a readable Excel file.');
  }
  const text = (name: string) => (files[name] ? strFromU8(files[name]) : null);
  const wb = text('xl/workbook.xml');
  if (!wb) throw new SheetError('This is not a readable Excel file.');
  const date1904 = /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(wb);
  const sheets = [...wb.matchAll(/<sheet\b([^>]*)\/?>/g)].map((m) => m[1] ?? '');
  const firstVisible = sheets.find((a) => !/state="(hidden|veryHidden)"/.test(a)) ?? sheets[0];
  const rid = firstVisible ? (attr(firstVisible, 'r:id') ?? attr(firstVisible, 'id')) : null;
  const rels = text('xl/_rels/workbook.xml.rels') ?? '';
  let target: string | null = null;
  for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    if (attr(m[1] ?? '', 'Id') === rid) target = attr(m[1] ?? '', 'Target');
  }
  const path = target
    ? target.startsWith('/')
      ? target.slice(1)
      : `xl/${target.replace(/^\.\//, '')}`
    : 'xl/worksheets/sheet1.xml';
  const xml = text(path) ?? text('xl/worksheets/sheet1.xml');
  if (!xml) throw new SheetError('The workbook has no sheet to read.');

  const shared: string[] = [];
  const sst = text('xl/sharedStrings.xml');
  if (sst)
    for (const m of sst.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(runText(m[1] ?? ''));

  const rows: Cell[][] = [];
  let cells = 0;
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rAttr = attr(rm[1] ?? '', 'r');
    const rowIdx = rAttr ? Number(rAttr) - 1 : rows.length;
    if (!Number.isInteger(rowIdx) || rowIdx < 0 || rowIdx > 1_048_575) continue;
    const row: Cell[] = [];
    let next = 0;
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const a = cm[1] ?? '';
      const body = cm[2] ?? '';
      const ref = attr(a, 'r');
      const col = ref ? colIndex(ref) : next;
      next = col + 1;
      if (col < 0 || col > 16_383) continue;
      const t = attr(a, 't');
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value: Cell = null;
      if (t === 's') value = v !== undefined ? (shared[Number(v)] ?? null) : null;
      else if (t === 'inlineStr') value = runText(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
      else if (t === 'str' || t === 'd') value = v !== undefined ? xmlText(v) : null;
      else if (t === 'b') value = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : null;
      else if (t === 'e') value = null;
      else if (v !== undefined && v.trim() !== '') {
        const n = Number(v);
        value = Number.isFinite(n) ? n : xmlText(v);
      }
      row[col] = value;
    }
    for (let i = 0; i < row.length; i++) row[i] ??= null;
    rows[rowIdx] = row;
    cells += row.length;
    if (cells > MAX_CELLS) throw new SheetError('The file is too large.');
  }
  for (let i = 0; i < rows.length; i++) rows[i] ??= [];
  return { rows, date1904 };
}

// ───────────── XLS (BIFF8 in a compound file) ─────────────

const END = 0xfffffffe;
const FREE = 0xffffffff;

/** The named stream of an OLE compound file ([MS-CFB]). */
function cfbStream(buf: Uint8Array, names: string[]): Uint8Array | null {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.length < 512 || dv.getUint32(0, true) !== 0xe011cfd0) return null;
  const sectorSize = 1 << dv.getUint16(0x1e, true);
  const miniSize = 1 << dv.getUint16(0x20, true);
  if (sectorSize !== 512 && sectorSize !== 4096) return null;
  const firstDir = dv.getUint32(0x30, true);
  const cutoff = dv.getUint32(0x38, true);
  const firstMiniFat = dv.getUint32(0x3c, true);
  let difatSector = dv.getUint32(0x44, true);
  const sectors = Math.floor((buf.length - sectorSize) / sectorSize);
  const sectorAt = (id: number) => {
    const off = (id + 1) * sectorSize;
    if (id >= sectors || off + sectorSize > buf.length)
      throw new SheetError('This Excel file is damaged.');
    return off;
  };
  const difat: number[] = [];
  for (let i = 0; i < 109; i++) difat.push(dv.getUint32(0x4c + i * 4, true));
  for (let guard = 0; difatSector !== END && difatSector !== FREE && guard < 10_000; guard++) {
    const off = sectorAt(difatSector);
    const per = sectorSize / 4 - 1;
    for (let i = 0; i < per; i++) difat.push(dv.getUint32(off + i * 4, true));
    difatSector = dv.getUint32(off + per * 4, true);
  }
  const fat: number[] = [];
  for (const s of difat) {
    if (s === FREE || s === END) continue;
    const off = sectorAt(s);
    for (let i = 0; i < sectorSize / 4; i++) fat.push(dv.getUint32(off + i * 4, true));
  }
  const chain = (start: number, table: number[]): number[] => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let s = start; s !== END && s !== FREE; s = table[s] ?? END) {
      if (seen.has(s) || s >= table.length) throw new SheetError('This Excel file is damaged.');
      seen.add(s);
      out.push(s);
    }
    return out;
  };
  const readChain = (start: number) => {
    const ids = chain(start, fat);
    const out = new Uint8Array(ids.length * sectorSize);
    ids.forEach((s, i) => {
      const off = sectorAt(s);
      out.set(buf.subarray(off, off + sectorSize), i * sectorSize);
    });
    return out;
  };
  const dir = readChain(firstDir);
  const ddv = new DataView(dir.buffer);
  const entries: { name: string; type: number; start: number; size: number }[] = [];
  for (let off = 0; off + 128 <= dir.length; off += 128) {
    const len = ddv.getUint16(off + 0x40, true);
    const name = new TextDecoder('utf-16le').decode(dir.subarray(off, off + Math.max(0, len - 2)));
    entries.push({
      name,
      type: dir[off + 0x42] ?? 0,
      start: ddv.getUint32(off + 0x74, true),
      size: ddv.getUint32(off + 0x78, true),
    });
  }
  const root = entries[0];
  const entry = entries.find((e) => e.type === 2 && names.includes(e.name));
  if (!root || !entry) return null;
  if (entry.size >= cutoff) return readChain(entry.start).subarray(0, entry.size);
  const ministream = readChain(root.start);
  const minifat: number[] = [];
  if (firstMiniFat !== END) {
    const mf = readChain(firstMiniFat);
    const mdv = new DataView(mf.buffer);
    for (let i = 0; i < mf.length / 4; i++) minifat.push(mdv.getUint32(i * 4, true));
  }
  const ids = chain(entry.start, minifat);
  const out = new Uint8Array(ids.length * miniSize);
  ids.forEach((s, i) => {
    out.set(ministream.subarray(s * miniSize, (s + 1) * miniSize), i * miniSize);
  });
  return out.subarray(0, entry.size);
}

/** Reads bytes across an SST record and its CONTINUE records. */
class Segments {
  private seg = 0;
  private off = 0;
  constructor(private readonly parts: Uint8Array[]) {}
  private ensure(): boolean {
    while (this.seg < this.parts.length && this.off >= (this.parts[this.seg]?.length ?? 0)) {
      this.seg++;
      this.off = 0;
    }
    return this.seg < this.parts.length;
  }
  byte(): number {
    if (!this.ensure()) throw new SheetError('This Excel file is damaged.');
    return this.parts[this.seg]?.[this.off++] ?? 0;
  }
  u16(): number {
    return this.byte() | (this.byte() << 8);
  }
  u32(): number {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }
  skip(n: number): void {
    for (let left = n; left > 0;) {
      if (!this.ensure()) return;
      const avail = (this.parts[this.seg]?.length ?? 0) - this.off;
      const take = Math.min(avail, left);
      this.off += take;
      left -= take;
    }
  }
  /** Characters of a string; at the start of a CONTINUE, one byte says if it is 16-bit. */
  chars(count: number, wide: boolean): string {
    let out = '';
    let left = count;
    let w = wide;
    while (left > 0) {
      const atEnd = this.off >= (this.parts[this.seg]?.length ?? 0);
      if (atEnd) {
        if (!this.ensure()) throw new SheetError('This Excel file is damaged.');
        w = (this.byte() & 1) === 1;
      }
      const part = this.parts[this.seg] ?? new Uint8Array();
      const avail = Math.floor((part.length - this.off) / (w ? 2 : 1));
      const take = Math.min(avail, left);
      if (take === 0) {
        this.off = part.length;
        continue;
      }
      const bytes = part.subarray(this.off, this.off + take * (w ? 2 : 1));
      out += w ? new TextDecoder('utf-16le').decode(bytes) : latin1(bytes);
      this.off += bytes.length;
      left -= take;
    }
    return out;
  }
  string(): string {
    const cch = this.u16();
    const flags = this.byte();
    const runs = flags & 0x08 ? this.u16() : 0;
    const ext = flags & 0x04 ? this.u32() : 0;
    const s = this.chars(cch, (flags & 1) === 1);
    this.skip(runs * 4 + ext);
    return s;
  }
}

function latin1(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return s;
}

function rk(v: number): number {
  let n: number;
  if (v & 0x02) n = v >> 2;
  else {
    const b = new DataView(new ArrayBuffer(8));
    b.setUint32(4, v & 0xfffffffc, true);
    b.setUint32(0, 0, true);
    n = b.getFloat64(0, true);
  }
  return v & 0x01 ? n / 100 : n;
}

function readXls(data: Uint8Array): Sheet {
  const wb = cfbStream(data, ['Workbook', 'Book']);
  if (!wb) throw new SheetError('This is not a readable Excel file.');
  const dv = new DataView(wb.buffer, wb.byteOffset, wb.byteLength);
  const records = (from: number) => {
    const out: { type: number; data: Uint8Array; pos: number }[] = [];
    for (let p = from; p + 4 <= wb.length;) {
      const type = dv.getUint16(p, true);
      const len = dv.getUint16(p + 2, true);
      out.push({ type, data: wb.subarray(p + 4, p + 4 + len), pos: p });
      p += 4 + len;
      if (type === 0x000a) break; // EOF
    }
    return out;
  };
  const globals = records(0);
  const bof = globals[0];
  if (!bof || (bof.type !== 0x0809 && bof.type !== 0x0409))
    throw new SheetError('This is not a readable Excel file.');
  if (bof.data.length >= 2 && ((bof.data[0] ?? 0) | ((bof.data[1] ?? 0) << 8)) !== 0x0600)
    throw new SheetError('This Excel file is too old. Save it as .xlsx and upload it again.');
  let date1904 = false;
  const sst: string[] = [];
  const sheets: { pos: number; hidden: boolean; kind: number }[] = [];
  for (let i = 0; i < globals.length; i++) {
    const r = globals[i];
    if (!r) continue;
    const rdv = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    if (r.type === 0x0022 && r.data.length >= 2) date1904 = rdv.getUint16(0, true) === 1;
    else if (r.type === 0x0085 && r.data.length >= 6)
      sheets.push({
        pos: rdv.getUint32(0, true),
        hidden: (r.data[4] ?? 0) !== 0,
        kind: r.data[5] ?? 0,
      });
    else if (r.type === 0x00fc && r.data.length >= 8) {
      const parts = [r.data.subarray(8)];
      for (let j = i + 1; globals[j]?.type === 0x003c; j++)
        parts.push(globals[j]?.data ?? new Uint8Array());
      const count = rdv.getUint32(4, true);
      const seg = new Segments(parts);
      for (let k = 0; k < count && k < 2_000_000; k++) {
        try {
          sst.push(seg.string());
        } catch {
          break;
        }
      }
    }
  }
  const sheet = sheets.find((s) => s.kind === 0 && !s.hidden) ?? sheets.find((s) => s.kind === 0);
  if (!sheet) throw new SheetError('The workbook has no sheet to read.');
  const rows: Cell[][] = [];
  let cells = 0;
  const put = (r: number, c: number, v: Cell) => {
    if (r > 1_048_575 || c > 16_383) return;
    const row = (rows[r] ??= []);
    row[c] = v;
    if (++cells > MAX_CELLS) throw new SheetError('The file is too large.');
  };
  let pendingString: { r: number; c: number } | null = null;
  for (const rec of records(sheet.pos)) {
    const d = rec.data;
    const rdv = new DataView(d.buffer, d.byteOffset, d.byteLength);
    if (d.length < 6 && rec.type !== 0x0207) continue;
    switch (rec.type) {
      case 0x00fd: // LABELSST
        if (d.length >= 10)
          put(rdv.getUint16(0, true), rdv.getUint16(2, true), sst[rdv.getUint32(6, true)] ?? null);
        break;
      case 0x0204: {
        // LABEL
        const seg = new Segments([d.subarray(6)]);
        const cch = seg.u16();
        const flags = seg.byte();
        put(rdv.getUint16(0, true), rdv.getUint16(2, true), seg.chars(cch, (flags & 1) === 1));
        break;
      }
      case 0x0203: // NUMBER
        if (d.length >= 14)
          put(rdv.getUint16(0, true), rdv.getUint16(2, true), rdv.getFloat64(6, true));
        break;
      case 0x027e: // RK
        if (d.length >= 10)
          put(rdv.getUint16(0, true), rdv.getUint16(2, true), rk(rdv.getUint32(6, true)));
        break;
      case 0x00bd: {
        // MULRK
        const r = rdv.getUint16(0, true);
        const first = rdv.getUint16(2, true);
        const n = Math.floor((d.length - 6) / 6);
        for (let k = 0; k < n; k++) put(r, first + k, rk(rdv.getUint32(4 + k * 6 + 2, true)));
        break;
      }
      case 0x0006: {
        // FORMULA: the cached result
        if (d.length < 14) break;
        const r = rdv.getUint16(0, true);
        const c = rdv.getUint16(2, true);
        if (rdv.getUint16(12, true) === 0xffff) {
          const kind = d[6];
          if (kind === 0) pendingString = { r, c };
          else if (kind === 1) put(r, c, d[8] ? 'TRUE' : 'FALSE');
        } else put(r, c, rdv.getFloat64(6, true));
        break;
      }
      case 0x0207: // STRING (after a FORMULA)
        if (pendingString && d.length >= 3) {
          const seg = new Segments([d]);
          const cch = seg.u16();
          const flags = seg.byte();
          put(pendingString.r, pendingString.c, seg.chars(cch, (flags & 1) === 1));
        }
        pendingString = null;
        break;
      case 0x0205: // BOOLERR
        if (d.length >= 8 && d[7] === 0)
          put(rdv.getUint16(0, true), rdv.getUint16(2, true), d[6] ? 'TRUE' : 'FALSE');
        break;
      default:
        break;
    }
  }
  for (let i = 0; i < rows.length; i++) {
    const row = (rows[i] ??= []);
    for (let j = 0; j < row.length; j++) row[j] ??= null;
  }
  return { rows, date1904 };
}

// ───────────── XLSX writer ─────────────

export interface WriteColumn {
  heading: string;
  width: number;
  /** Keep typed values as text (phone numbers keep their leading zeros and +). */
  text?: boolean;
  /** Values are yyyy-mm-dd dates, written as Excel dates. */
  date?: boolean;
  /** Offer these choices in a dropdown (data validation) for the first `listRows` rows. */
  list?: readonly string[];
}

export interface WriteSheet {
  name: string;
  columns: WriteColumn[];
  rows: (string | number | null)[][];
  /** How many rows get the dropdown (the template has room for this many leads). */
  listRows?: number;
}

const esc = (s: string) =>
  s
    // Characters XML 1.0 does not allow.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function colName(i: number): string {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Days since 1899-12-30 for a yyyy-mm-dd date (Excel's date serial). */
function serial(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  return Math.round(
    (Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - Date.UTC(1899, 11, 30)) / 86_400_000,
  );
}

function sheetXml(s: WriteSheet): string {
  const cols = s.columns
    .map(
      (c, i) =>
        `<col min="${String(i + 1)}" max="${String(i + 1)}" width="${String(c.width)}" customWidth="1"${c.text ? ' style="2"' : c.date ? ' style="3"' : ''}/>`,
    )
    .join('');
  const cell = (
    ref: string,
    v: string | number | null,
    col: WriteColumn | undefined,
    head: boolean,
  ) => {
    if (head)
      return `<c r="${ref}" s="1" t="inlineStr"><is><t>${esc(String(v ?? ''))}</t></is></c>`;
    if (v === null || v === '') return '';
    if (col?.date && typeof v === 'string') {
      const n = serial(v);
      if (n !== null) return `<c r="${ref}" s="3"><v>${String(n)}</v></c>`;
    }
    if (typeof v === 'number' && !col?.text) return `<c r="${ref}"><v>${String(v)}</v></c>`;
    const text = String(v);
    return `<c r="${ref}"${col?.text ? ' s="2"' : ''} t="inlineStr"><is><t xml:space="preserve">${esc(text)}</t></is></c>`;
  };
  const all = [s.columns.map((c) => c.heading), ...s.rows];
  const rows = all
    .map(
      (r, ri) =>
        `<row r="${String(ri + 1)}">${r.map((v, ci) => cell(`${colName(ci)}${String(ri + 1)}`, v, s.columns[ci], ri === 0)).join('')}</row>`,
    )
    .join('');
  const lists = s.columns
    .map((c, i) => ({ c, i }))
    .filter((x) => x.c.list?.length)
    .map(({ c, i }) => {
      const last = Math.max(s.listRows ?? 0, s.rows.length) + 1;
      const formula = `"${(c.list ?? []).map((x) => x.replace(/"/g, '""')).join(',')}"`;
      return `<dataValidation type="list" allowBlank="1" showErrorMessage="1" errorTitle="Status" error="Choose a status from the list." sqref="${colName(i)}2:${colName(i)}${String(last)}"><formula1>${esc(formula)}</formula1></dataValidation>`;
    });
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${rows}</sheetData>` +
    `<autoFilter ref="A1:${colName(s.columns.length - 1)}${String(all.length)}"/>` +
    (lists.length
      ? `<dataValidations count="${String(lists.length)}">${lists.join('')}</dataValidations>`
      : '') +
    `</worksheet>`
  );
}

const STYLES =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts>` +
  `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>` +
  `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0B2A5B"/><bgColor indexed="64"/></patternFill></fill></fills>` +
  `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` +
  `<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

export function writeXlsx(sheets: WriteSheet[]): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_s, i) => `<Override PartName="/xl/worksheets/sheet${String(i + 1)}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    ),
    '_rels/.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    'xl/workbook.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name.slice(0, 31))}" sheetId="${String(i + 1)}" r:id="rId${String(i + 1)}"/>`).join('')}</sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_s, i) => `<Relationship Id="rId${String(i + 1)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${String(i + 1)}.xml"/>`).join('')}<Relationship Id="rId${String(sheets.length + 1)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ),
    'xl/styles.xml': strToU8(STYLES),
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${String(i + 1)}.xml`] = strToU8(sheetXml(s));
  });
  return zipSync(files, { level: 6 });
}
