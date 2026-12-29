import { createRequire } from 'node:module';
import {
  REPORT_METRICS,
  type SocialReportFigure,
  type SocialReportPost,
  type SocialReportView,
} from '@flydesk/shared';
import PDFDocument from 'pdfkit';
import {
  localTime,
  METRIC_TEXT,
  platformText,
  REASON_TEXT,
  STATUS_TEXT,
} from './social-report.csv.js';

/**
 * The report as a PDF (ADR 0074): the totals, the table per platform, the posts per day, and the
 * list of posts. DejaVu Sans covers Latin and Arabic, so titles in either read correctly.
 */

const require = createRequire(import.meta.url);
const FONT = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

const INK = '#1b1f24';
const MUTED = '#5c6670';
const LINE = '#d9dee3';
const HEAD = '#f1f4f6';
/** Published, by hand, failed: the chart's colours on white (checked for colour blindness). */
const SERIES = { published: '#257de0', manual: '#00b894', failed: '#f47230' } as const;
const MARGIN = 36;
/** A longer list belongs in the CSV; the PDF says so. */
export const PDF_POSTS = 500;

type Doc = PDFKit.PDFDocument;
type Font = 'r' | 'b';

const whole = new Intl.NumberFormat('en-US');
const n = (v: number) => whole.format(v);

/** Arabic is shaped as one run (letters joined, right to left) instead of word by word. */
const options = (text: string): PDFKit.Mixins.TextOptions =>
  /[\u0590-\u08FF]/.test(text) ? { lineBreak: false, features: ['rlig'] } : { lineBreak: false };

/** Characters the font has no letter for (emoji) and control characters are left out. */
const clean = (s: string) =>
  s
    .replace(/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u200D|\uFE0F/gu, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim();

function fit(doc: Doc, raw: string, width: number): string {
  const text = clean(raw);
  if (doc.widthOfString(text) <= width) return text;
  const letters = Array.from(text);
  let lo = 0;
  let hi = letters.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (doc.widthOfString(`${letters.slice(0, mid).join('').trimEnd()}…`) <= width) lo = mid;
    else hi = mid - 1;
  }
  return `${letters.slice(0, lo).join('').trimEnd()}…`;
}

function put(
  doc: Doc,
  raw: string,
  x: number,
  y: number,
  width: number,
  o: { size?: number; font?: Font; color?: string; align?: 'left' | 'right'; link?: string } = {},
): void {
  doc
    .font(o.font === 'b' ? BOLD : FONT)
    .fontSize(o.size ?? 8)
    .fillColor(o.color ?? INK);
  const text = fit(doc, raw, width);
  const at = o.align === 'right' ? x + width - doc.widthOfString(text) : x;
  doc.text(text, at, y, options(text));
  if (o.link && /^https:\/\//.test(o.link))
    doc.link(x, y, Math.min(width, doc.widthOfString(text)), (o.size ?? 8) + 3, o.link);
}

const rule = (doc: Doc, y: number, x1: number, x2: number) =>
  doc.moveTo(x1, y).lineTo(x2, y).lineWidth(0.5).strokeColor(LINE).stroke();

const change = (f: SocialReportFigure): string => {
  if (f.value === null || f.previous === null) return '';
  if (f.change === null) return f.previous === f.value ? 'no change' : `before: ${n(f.previous)}`;
  if (f.change === 0) return 'no change';
  return `${f.change > 0 ? '+' : ''}${String(f.change)} %`;
};

export function reportPdf(
  r: SocialReportView,
  posts: SocialReportPost[],
  business: string,
): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: MARGIN,
    bufferPages: true,
    info: { Title: `Social media report ${r.from} to ${r.to}`, Author: clean(business) },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    doc.on('error', reject);
  });
  const left = MARGIN;
  const width = doc.page.width - MARGIN * 2;
  const right = left + width;
  const bottom = doc.page.height - MARGIN - 14;
  let y = MARGIN;

  put(doc, 'Social media report', left, y, width / 2, { size: 16, font: 'b' });
  put(doc, business, left + width / 2, y + 4, width / 2, { size: 10, align: 'right' });
  y += 24;
  const span = r.from === r.to ? r.from : `${r.from} to ${r.to}`;
  const before =
    r.previousFrom === r.previousTo ? r.previousFrom : `${r.previousFrom} to ${r.previousTo}`;
  put(doc, `${span} (${r.timeZone}), compared with ${before}`, left, y, width, {
    size: 9,
    color: MUTED,
  });
  y += 13;
  put(
    doc,
    `Figures last synced: ${r.lastSyncedAt ? localTime(r.lastSyncedAt, r.timeZone) : 'not yet'}${r.running ? '. The period has not ended yet.' : ''}`,
    left,
    y,
    width,
    { size: 9, color: MUTED },
  );
  y += 24;

  // The table per platform.
  const first = 92;
  const col = (width - first) / REPORT_METRICS.length;
  doc.rect(left, y, width, 18).fill(HEAD);
  put(doc, 'Platform', left + 4, y + 5, first - 8, { font: 'b' });
  REPORT_METRICS.forEach((m, i) => {
    put(doc, METRIC_TEXT[m], left + first + col * i, y + 5, col - 6, {
      font: 'b',
      align: 'right',
      size: 7.5,
    });
  });
  y += 18;
  const reasons = new Set<string>();
  const row = (label: string, figures: SocialReportView['totals'], font: Font) => {
    put(doc, label, left + 4, y + 5, first - 8, { font, size: 8.5 });
    REPORT_METRICS.forEach((m, i) => {
      const f = figures[m];
      const x = left + first + col * i;
      if (f.value === null) {
        put(doc, 'not available', x, y + 5, col - 6, { align: 'right', color: MUTED, size: 7 });
        if (f.reason) reasons.add(`${METRIC_TEXT[m]}, ${label}: ${REASON_TEXT[f.reason]}`);
        return;
      }
      put(doc, `${n(f.value)}${f.partial ? '*' : ''}`, x, y + 5, col - 6, {
        font,
        align: 'right',
        size: 8.5,
      });
      put(doc, change(f), x, y + 16, col - 6, { align: 'right', color: MUTED, size: 6.5 });
    });
    y += 27;
    rule(doc, y, left, right);
  };
  for (const p of r.rows) row(p.label, p.figures, 'r');
  row('Total', r.totals, 'b');
  y += 8;
  const note = (text: string) => {
    doc.font(FONT).fontSize(7.5).fillColor(MUTED);
    const h = doc.heightOfString(text, { width });
    if (y + h > bottom) {
      doc.addPage();
      y = MARGIN;
      doc.font(FONT).fontSize(7.5).fillColor(MUTED);
    }
    doc.text(text, left, y, { width });
    y += h + 3;
  };
  const lacks = (f: SocialReportView['totals']) => REPORT_METRICS.some((m) => f[m].partial);
  if (lacks(r.totals) || r.rows.some((p) => lacks(p.figures)))
    note('* Some posts or accounts gave no figure, so the real number is higher or not known.');
  note(
    'Views, reach and engagement are what the posts published in the period have reached until the last sync, as the platforms report them. Reach adds up the posts, so one person can count more than once. Posts made by hand have no figures.',
  );
  if (r.manualWaiting)
    note(`${n(r.manualWaiting)} posts of the period still wait to be posted by hand.`);
  const why = r.rows.flatMap((p) => (p.syncError ? [`${p.label}: ${clean(p.syncError)}`] : []));
  if (why.length) note(`Last sync problems. ${why.join(' ')}`);

  // Posts per day or week.
  const height = 120;
  if (y + height + 50 > bottom) {
    doc.addPage();
    y = MARGIN;
  } else y += 10;
  put(doc, r.bucket === 'day' ? 'Posts per day' : 'Posts per week', left, y, width / 2, {
    size: 11,
    font: 'b',
  });
  let lx = right - 240;
  for (const [key, label] of [
    ['published', 'Published'],
    ['manual', 'Posted by hand'],
    ['failed', 'Failed'],
  ] as const) {
    doc.rect(lx, y + 3, 8, 8).fill(SERIES[key]);
    put(doc, label, lx + 12, y + 2, 70, { color: MUTED });
    lx += 82;
  }
  y += 22;
  const max = Math.max(1, ...r.series.map((s) => s.published + s.manual + s.failed));
  const base = y + height;
  const plot = left + 24;
  const slot = (right - plot) / r.series.length;
  const bar = Math.min(24, Math.max(2, slot * 0.6));
  for (const tick of [...new Set([0, Math.ceil(max / 2), max])]) {
    const ty = base - (tick / max) * height;
    rule(doc, ty, plot, right);
    put(doc, n(tick), left, ty - 4, 18, { align: 'right', color: MUTED, size: 7 });
  }
  const every = Math.ceil(r.series.length / 12);
  r.series.forEach((s, i) => {
    const x = plot + slot * i + (slot - bar) / 2;
    let top = base;
    for (const key of ['published', 'manual', 'failed'] as const) {
      if (!s[key]) continue;
      const h = (s[key] / max) * height;
      doc.rect(x, top - h, bar, Math.max(0.5, h - 1)).fill(SERIES[key]);
      top -= h;
    }
    if (i % every === 0)
      put(doc, s.day.slice(5), plot + slot * i, base + 5, Math.max(slot * every - 2, 24), {
        color: MUTED,
        size: 7,
      });
  });
  y = base + 24;

  // Every post.
  const cols = [
    ['Platform', 58],
    ['Account', 92],
    ['Post', 150],
    ['Status', 78],
    ['Scheduled', 80],
    ['Published', 80],
    ['Views', 42],
    ['Reach', 42],
    ['Engag.', 42],
    ['Reason or note', width - 664],
  ] as const;
  const head = () => {
    doc.rect(left, y, width, 16).fill(HEAD);
    let x = left;
    cols.forEach(([label, w], i) => {
      put(doc, label, x + 3, y + 4, w - 6, {
        font: 'b',
        size: 7.5,
        align: i >= 6 && i <= 8 ? 'right' : 'left',
      });
      x += w;
    });
    y += 16;
  };
  if (posts.length) {
    doc.addPage();
    y = MARGIN;
    put(doc, `Posts (${n(posts.length)}), times in ${r.timeZone}`, left, y, width, {
      size: 11,
      font: 'b',
    });
    y += 20;
    head();
    for (const p of posts.slice(0, PDF_POSTS)) {
      const reason = clean(p.reason ?? '');
      doc.font(FONT).fontSize(7);
      // A long reason gets its own line under the post instead of being cut.
      const below = doc.widthOfString(reason) > cols[9][1] - 6;
      const high = below ? 26 : 15;
      if (y + high > bottom) {
        doc.addPage();
        y = MARGIN;
        head();
      }
      const value = (m: 'views' | 'reach' | 'engagement') => {
        const f = p.metrics[m];
        return f.value === null ? (f.reason ? 'n/a' : '') : n(f.value);
      };
      const cells = [
        platformText(p.platform),
        p.account,
        p.title,
        p.status === 'manual_waiting' ? 'Waiting, by hand' : STATUS_TEXT[p.status],
        localTime(p.scheduledAt, r.timeZone),
        localTime(p.publishedAt, r.timeZone),
        value('views'),
        value('reach'),
        value('engagement'),
        below ? '' : reason,
      ];
      let x = left;
      cols.forEach(([, w], i) => {
        put(doc, cells[i] ?? '', x + 3, y + 4, w - 6, {
          size: 7,
          align: i >= 6 && i <= 8 ? 'right' : 'left',
          ...(i === 2 && p.url ? { link: p.url, color: '#1c5fb0' } : {}),
        });
        x += w;
      });
      if (below) put(doc, reason, left + 153, y + 15, width - 156, { size: 7, color: MUTED });
      y += high;
      rule(doc, y, left, right);
    }
    y += 6;
    if (posts.length > PDF_POSTS)
      note(`Only the newest ${n(PDF_POSTS)} posts are listed here. The CSV of posts has them all.`);
  }
  if (reasons.size) {
    doc.addPage();
    y = MARGIN;
    put(doc, 'Figures that are not available', left, y, width, { size: 11, font: 'b' });
    y += 20;
    for (const t of reasons) note(t);
  }

  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(i);
    // Below the bottom margin pdfkit would start a new page.
    doc.page.margins.bottom = 0;
    put(
      doc,
      `Page ${String(i + 1)} of ${String(pages.count)}`,
      left,
      doc.page.height - MARGIN,
      width,
      { size: 7, color: MUTED, align: 'right' },
    );
  }
  doc.end();
  return done;
}
