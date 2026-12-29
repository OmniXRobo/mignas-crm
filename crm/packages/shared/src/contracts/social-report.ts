import { z } from 'zod';
import { SOCIAL_PLATFORMS } from './social.js';

/**
 * The social media report (ADR 0074): what was published in a period, per platform and in total,
 * with the figures each platform gives. A figure the platform does not give is null with a
 * reason, never zero and never an estimate.
 */

/** Threads has no connection in the CRM yet; its row says so. */
export const REPORT_PLATFORMS = [
  'facebook',
  'instagram',
  'tiktok',
  'linkedin',
  'x',
  'youtube',
  'snapchat',
  'pinterest',
  'threads',
] as const;
export type ReportPlatform = (typeof REPORT_PLATFORMS)[number];

export const REPORT_PLATFORM_LABEL: Record<ReportPlatform, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  linkedin: 'LinkedIn',
  x: 'X',
  youtube: 'YouTube',
  snapchat: 'Snapchat',
  pinterest: 'Pinterest',
  threads: 'Threads',
};

/** Figures the platforms give for one post. Engagement is likes, comments, shares and saves. */
export const POST_METRICS = [
  'views',
  'reach',
  'engagement',
  'likes',
  'comments',
  'shares',
  'saves',
  'clicks',
] as const;
export type PostMetric = (typeof POST_METRICS)[number];

/** The report's columns, in order. */
export const REPORT_METRICS = [
  'published',
  'failed',
  'manual',
  'views',
  'reach',
  'engagement',
  'followers',
  'messages',
  'leads',
] as const;
export type SocialReportMetric = (typeof REPORT_METRICS)[number];

export const METRIC_REASONS = [
  /** No account of this platform is connected. */
  'not_connected',
  /** The platform (or the way it is connected) does not give this figure. */
  'not_supported',
  /** The connection lacks the permission the platform asks for. */
  'permission',
  /** Published, but the platform has not given the figure yet. */
  'not_ready',
  /** The first hourly sync has not run yet. */
  'not_synced',
  /** The platform answered with an error. */
  'error',
  /** The CRM did not record it at that time (followers are kept from the first sync on). */
  'no_history',
  /** Posted by hand: the CRM has no link to the platform's figures. */
  'by_hand',
  /** Lead automation is off, so the CRM does not record where leads come from. */
  'leads_off',
] as const;
export type MetricReason = (typeof METRIC_REASONS)[number];

export const isMetricReason = (v: unknown): v is MetricReason =>
  (METRIC_REASONS as readonly unknown[]).includes(v);

export interface SocialReportFigure {
  /** Null: not available, for `reason`. */
  value: number | null;
  reason: MetricReason | null;
  /** The value leaves something out: some posts or accounts gave no figure. */
  partial: boolean;
  /** The same figure for the period before, and the change in percent (null when either lacks). */
  previous: number | null;
  change: number | null;
}

export type SocialReportFigures = Record<SocialReportMetric, SocialReportFigure>;

export interface SocialReportRow {
  /** `other`: hand-posted places outside these platforms, and Meta ad leads Meta does not split. */
  platform: ReportPlatform | 'other';
  label: string;
  connected: boolean;
  accounts: string[];
  figures: SocialReportFigures;
  /** By-hand posts of the period still waiting for someone. */
  manualWaiting: number;
  /** Last time the platform's figures were read, and what went wrong since. */
  lastSyncedAt: string | null;
  syncError: string | null;
}

export interface SocialReportPoint {
  /** First day of the bucket, YYYY-MM-DD in the report's time zone. */
  day: string;
  published: number;
  failed: number;
  manual: number;
  /** Null: no post of that day has the figure. */
  views: number | null;
  engagement: number | null;
}

export interface SocialReportView {
  period: SocialReportPeriod;
  timeZone: string;
  /** First and last day, YYYY-MM-DD in `timeZone`. */
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
  /** The period has not ended yet. */
  running: boolean;
  rows: SocialReportRow[];
  totals: SocialReportFigures;
  manualWaiting: number;
  bucket: 'day' | 'week';
  series: SocialReportPoint[];
  /** The oldest of the platforms' last syncs is on each row; this is the newest. */
  lastSyncedAt: string | null;
  generatedAt: string;
}

export const SOCIAL_REPORT_PERIODS = ['daily', 'yesterday', 'weekly', 'custom'] as const;
export type SocialReportPeriod = (typeof SOCIAL_REPORT_PERIODS)[number];

export const SOCIAL_REPORT_MAX_DAYS = 366;

const day = z.iso.date('Use YYYY-MM-DD.');
const DAY_MS = 86_400_000;

const reportFields = z.object({
  period: z.enum(SOCIAL_REPORT_PERIODS).default('daily'),
  /** Daily: that day; weekly: the week (Monday to Sunday) with that day. Default: today. */
  date: day.optional(),
  /** Custom: first and last day, both included. */
  from: day.optional(),
  to: day.optional(),
});

const checkRange = (
  q: { period: SocialReportPeriod; from?: string | undefined; to?: string | undefined },
  ctx: z.RefinementCtx,
) => {
  if (q.period !== 'custom') return;
  if (!q.from) ctx.addIssue({ code: 'custom', path: ['from'], message: 'Choose the first day.' });
  if (!q.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'Choose the last day.' });
  if (!q.from || !q.to) return;
  const days = (Date.parse(q.to) - Date.parse(q.from)) / DAY_MS + 1;
  if (days < 1)
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'The last day is before the first.' });
  else if (days > SOCIAL_REPORT_MAX_DAYS)
    ctx.addIssue({
      code: 'custom',
      path: ['to'],
      message: `Choose at most ${String(SOCIAL_REPORT_MAX_DAYS)} days.`,
    });
};

export const socialReportQuerySchema = reportFields.superRefine(checkRange);
export type SocialReportQuery = z.output<typeof socialReportQuerySchema>;

export const REPORT_POST_STATUSES = [
  'published',
  'failed',
  'skipped',
  'manual_done',
  'manual_waiting',
] as const;
export type ReportPostStatus = (typeof REPORT_POST_STATUSES)[number];

export const socialReportPostsQuerySchema = reportFields
  .extend({
    platform: z.enum([...REPORT_PLATFORMS, 'other']).optional(),
    status: z.enum(REPORT_POST_STATUSES).optional(),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .superRefine(checkRange);
export type SocialReportPostsQuery = z.output<typeof socialReportPostsQuerySchema>;

export const socialReportExportQuerySchema = reportFields
  .extend({
    /** CSV only: the table per platform, or one line per post. */
    part: z.enum(['summary', 'posts']).default('summary'),
  })
  .superRefine(checkRange);

export interface PostFigure {
  value: number | null;
  reason: MetricReason | null;
}

export interface SocialReportPost {
  id: string;
  platform: ReportPlatform | 'other';
  /** The account or place it was posted to. */
  account: string;
  title: string;
  url: string | null;
  status: ReportPostStatus;
  scheduledAt: string;
  publishedAt: string | null;
  /** Why it failed, was left out, or must be posted by hand. */
  reason: string | null;
  metrics: Record<PostMetric, PostFigure>;
  lastSyncedAt: string | null;
}

export interface SocialReportPostsView {
  timeZone: string;
  from: string;
  to: string;
  total: number;
  posts: SocialReportPost[];
  nextOffset: number | null;
}

const isPlatform = (v: string): v is ReportPlatform =>
  (REPORT_PLATFORMS as readonly string[]).includes(v);

/** The platform a by-hand destination belongs to. */
export function platformOfPlace(kind: string): ReportPlatform | 'other' {
  if (isPlatform(kind)) return kind;
  if (kind.startsWith('facebook')) return 'facebook';
  if (kind.startsWith('linkedin')) return 'linkedin';
  if (kind === 'x_community') return 'x';
  return 'other';
}

const UTM_ALIASES: Record<string, ReportPlatform> = {
  fb: 'facebook',
  'facebook.com': 'facebook',
  ig: 'instagram',
  'instagram.com': 'instagram',
  tt: 'tiktok',
  'tiktok.com': 'tiktok',
  'linkedin.com': 'linkedin',
  twitter: 'x',
  'x.com': 'x',
  'twitter.com': 'x',
  't.co': 'x',
  yt: 'youtube',
  'youtube.com': 'youtube',
  'snapchat.com': 'snapchat',
  snap: 'snapchat',
  'pinterest.com': 'pinterest',
  'threads.net': 'threads',
  'threads.com': 'threads',
};

/**
 * The platform a lead came from, from what the lead itself carries: its source or its link's
 * `utm_source`. Meta's click-to-WhatsApp ads and lead forms do not say whether the ad ran on
 * Facebook or Instagram, so they are `other`. Null: not from social media, or not known.
 */
export function platformOfLead(lead: {
  source: string;
  utmSource: string | null;
}): ReportPlatform | 'other' | null {
  const utm =
    lead.utmSource
      ?.trim()
      .toLowerCase()
      .replace(/^www\./, '') ?? '';
  const named = isPlatform(utm) ? utm : UTM_ALIASES[utm];
  if (named) return named;
  if (utm === 'facebook_group' || utm === 'linkedin_group' || utm === 'linkedin_profile')
    return platformOfPlace(utm);
  if (lead.source === 'facebook_ads') return 'facebook';
  if (lead.source === 'instagram_ads') return 'instagram';
  if (lead.source === 'linkedin') return 'linkedin';
  if (lead.source === 'click_to_whatsapp' || lead.source === 'meta_lead_form') return 'other';
  return null;
}

/**
 * Whether a platform gives a figure at all, for the way the account is connected (official docs,
 * docs/integrations/social-metrics.md). What is not here is shown as "not available".
 */
export function supportsMetric(
  platform: ReportPlatform | 'other',
  metric: PostMetric | 'followers' | 'messages',
  via: { buffer: boolean; profile: boolean } = { buffer: false, profile: false },
): boolean {
  if (via.profile) return false;
  const has = (list: readonly string[]) => list.includes(metric);
  if (via.buffer) return has(POST_METRICS);
  switch (platform) {
    case 'facebook':
      return has([
        'views',
        'reach',
        'engagement',
        'likes',
        'comments',
        'shares',
        'followers',
        'messages',
      ]);
    case 'instagram':
      return has([
        'views',
        'reach',
        'engagement',
        'likes',
        'comments',
        'shares',
        'saves',
        'followers',
        'messages',
      ]);
    case 'linkedin':
      return has([
        'views',
        'reach',
        'engagement',
        'likes',
        'comments',
        'shares',
        'clicks',
        'followers',
      ]);
    case 'x':
      return has([
        'views',
        'engagement',
        'likes',
        'comments',
        'shares',
        'saves',
        'followers',
        'messages',
      ]);
    case 'youtube':
      return has(['views', 'engagement', 'likes', 'comments', 'followers']);
    default:
      return false;
  }
}

/** Platforms whose posts can be read at all, for the report's rows. */
export const isSocialPlatform = (p: string): boolean =>
  (SOCIAL_PLATFORMS as readonly string[]).includes(p);
