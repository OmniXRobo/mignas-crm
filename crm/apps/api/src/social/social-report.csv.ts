import {
  type MetricReason,
  POST_METRICS,
  REPORT_METRICS,
  REPORT_PLATFORM_LABEL,
  type ReportPostStatus,
  type SocialReportFigure,
  type SocialReportPost,
  type SocialReportView,
} from '@flydesk/shared';

/** Plain words for the exports, which are in English like the CRM's other files. */
export const REASON_TEXT: Record<MetricReason, string> = {
  not_connected: 'Not available: no account connected',
  not_supported: 'Not available from this platform',
  permission: 'Not available: the connection lacks the permission',
  not_ready: 'Not available yet from the platform',
  not_synced: 'Not available: not read yet',
  error: 'Not available: the platform answered with an error',
  no_history: 'Not available: not recorded at that time',
  by_hand: 'Not available for posts made by hand',
  leads_off: 'Not available: lead automation is off',
};

export const METRIC_TEXT: Record<(typeof REPORT_METRICS)[number], string> = {
  published: 'Published',
  failed: 'Failed',
  manual: 'Posted by hand',
  views: 'Views',
  reach: 'Reach',
  engagement: 'Engagement',
  followers: 'Followers',
  messages: 'Messages',
  leads: 'Leads',
};

export const STATUS_TEXT: Record<ReportPostStatus, string> = {
  published: 'Published',
  failed: 'Failed',
  skipped: 'Not published',
  manual_done: 'Posted by hand',
  manual_waiting: 'Waiting to be posted by hand',
};

export const platformText = (p: SocialReportPost['platform']): string =>
  p === 'other' ? 'Other' : REPORT_PLATFORM_LABEL[p];

/** An instant as `YYYY-MM-DD HH:mm` in the report's time zone. */
export function localTime(iso: string | null, timeZone: string): string {
  if (!iso) return '';
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value]),
  );
  return `${p.year ?? ''}-${p.month ?? ''}-${p.day ?? ''} ${p.hour ?? ''}:${p.minute ?? ''}`;
}

/**
 * One cell. Text that a spreadsheet would run as a formula is written with a leading apostrophe
 * (post titles and platform errors are other people's text); numbers stay numbers.
 */
export function csvCell(v: string | number | null): string {
  if (v === null) return '';
  if (typeof v === 'number') return String(v);
  const safe = /^[\s]*[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const line = (cells: (string | number | null)[]) => cells.map(csvCell).join(',');

const figure = (f: { value: number | null; reason: MetricReason | null }): string | number =>
  f.value ?? (f.reason ? REASON_TEXT[f.reason] : '');

export function reportCsv(
  r: SocialReportView,
  posts: SocialReportPost[],
  part: 'summary' | 'posts',
): Buffer {
  const lines: string[] = [];
  if (part === 'summary') {
    lines.push(
      line([
        'Platform',
        'From',
        'To',
        ...REPORT_METRICS.flatMap((m) => [
          METRIC_TEXT[m],
          `${METRIC_TEXT[m]} (${r.previousFrom} to ${r.previousTo})`,
          `${METRIC_TEXT[m]} change %`,
        ]),
        'Waiting to be posted by hand',
        'Incomplete figures',
        `Last synced (${r.timeZone})`,
      ]),
    );
    const row = (
      label: string,
      figures: Record<(typeof REPORT_METRICS)[number], SocialReportFigure>,
      waiting: number,
      synced: string | null,
    ) =>
      line([
        label,
        r.from,
        r.to,
        ...REPORT_METRICS.flatMap((m) => [
          figure(figures[m]),
          figures[m].previous,
          figures[m].change,
        ]),
        waiting,
        REPORT_METRICS.filter((m) => figures[m].partial)
          .map((m) => METRIC_TEXT[m])
          .join('; '),
        localTime(synced, r.timeZone),
      ]);
    for (const p of r.rows) lines.push(row(p.label, p.figures, p.manualWaiting, p.lastSyncedAt));
    lines.push(row('Total', r.totals, r.manualWaiting, r.lastSyncedAt));
  } else {
    lines.push(
      line([
        'Platform',
        'Account',
        'Post',
        'Link',
        'Status',
        `Scheduled (${r.timeZone})`,
        `Published (${r.timeZone})`,
        ...POST_METRICS.map((m) => `${m.charAt(0).toUpperCase()}${m.slice(1)}`),
        'Reason or note',
        `Last synced (${r.timeZone})`,
      ]),
    );
    for (const p of posts)
      lines.push(
        line([
          platformText(p.platform),
          p.account,
          p.title,
          p.url,
          STATUS_TEXT[p.status],
          localTime(p.scheduledAt, r.timeZone),
          localTime(p.publishedAt, r.timeZone),
          ...POST_METRICS.map((m) => figure(p.metrics[m])),
          p.reason,
          localTime(p.lastSyncedAt, r.timeZone),
        ]),
      );
  }
  // The mark tells Excel the file is UTF-8, so Arabic titles open correctly.
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
}
