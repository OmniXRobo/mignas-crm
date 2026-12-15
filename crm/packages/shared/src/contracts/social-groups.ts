import { z } from 'zod';

/**
 * Facebook and LinkedIn group automation (ADR 0054): a group library per business, relevance
 * scores for each post, pacing limits the business sets itself, account protection (publishing
 * holds) and lead attribution. Neither platform offers an official API to post in groups, so every
 * group publication is assisted: the CRM chooses, schedules and prepares it, a person posts it and
 * confirms. Nothing is posted through browser automation or unofficial APIs.
 */

export const GROUP_KINDS = ['facebook_group', 'linkedin_group'] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];
export const isGroupKind = (k: string): k is GroupKind =>
  (GROUP_KINDS as readonly string[]).includes(k);

export const GROUP_PROMOTION = ['allowed', 'limited', 'prohibited', 'unknown'] as const;
export const GROUP_MEMBERSHIP = ['member', 'pending', 'not_member', 'unknown'] as const;
export const GROUP_PERMISSION = ['can_post', 'needs_approval', 'cannot_post', 'unknown'] as const;
export const GROUP_ACTIVITY = ['high', 'medium', 'low', 'unknown'] as const;
export type GroupPromotion = (typeof GROUP_PROMOTION)[number];
export type GroupMembership = (typeof GROUP_MEMBERSHIP)[number];
export type GroupPermission = (typeof GROUP_PERMISSION)[number];
export type GroupActivity = (typeof GROUP_ACTIVITY)[number];

/** Regions accepted besides ISO 3166 alpha-2 country codes. */
export const COUNTRY_REGIONS: Record<string, string[]> = {
  GCC: ['AE', 'SA', 'QA', 'KW', 'BH', 'OM'],
  /** Worldwide: matches any country, a little below an exact match. */
  WW: [],
};

/** "uae, Saudi" style input is not guessed: codes only, upper-cased. */
const countryCode = z
  .string()
  .trim()
  .toUpperCase()
  .refine((c) => /^[A-Z]{2}$/.test(c) || c in COUNTRY_REGIONS, {
    message: 'Use two-letter country codes (AE, SA, IN…), GCC or WW.',
  });
const languageCode = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z]{2}$/, 'Use two-letter language codes (en, ar, hi…).');

export const countryList = z.array(countryCode).max(30).default([]);
export const languageList = z.array(languageCode).max(10).default([]);

/**
 * A Facebook or LinkedIn group address reduced to the platform and the group's id or name in
 * the address, so the same group is never saved twice. Null when it is not a group address.
 */
export function groupUrlKey(raw: string): { kind: GroupKind; key: string; url: string } | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m|web|mbasic|business)\./, '');
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts[0]?.toLowerCase() !== 'groups' || !parts[1]) return null;
  const id = decodeURIComponent(parts[1]).toLowerCase();
  if (!/^[\p{L}\p{N}._-]{1,200}$/u.test(id)) return null;
  if (host === 'facebook.com' || host === 'fb.com')
    return {
      kind: 'facebook_group',
      key: `fb:${id}`,
      url: `https://www.facebook.com/groups/${encodeURIComponent(id)}`,
    };
  if (host === 'linkedin.com')
    return {
      kind: 'linkedin_group',
      key: `li:${id}`,
      url: `https://www.linkedin.com/groups/${encodeURIComponent(id)}`,
    };
  return null;
}

const text = (max: number) => z.string().trim().max(max).nullable().default(null);

export const groupInputSchema = z
  .object({
    kind: z.enum(GROUP_KINDS),
    name: z.string().trim().min(1, 'Give the group a name.').max(160),
    url: z.string().trim().max(1000),
    /** The company inside the business whose group library it belongs to. */
    brand: text(80),
    notes: text(1000),
    enabled: z.boolean().default(true),
    blacklisted: z.boolean().default(false),
    blacklistReason: text(300),
    categories: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
    countries: countryList,
    languages: languageList,
    audience: text(300),
    promotion: z.enum(GROUP_PROMOTION).default('unknown'),
    rulesNote: text(1000),
    membership: z.enum(GROUP_MEMBERSHIP).default('unknown'),
    permission: z.enum(GROUP_PERMISSION).default('unknown'),
    activity: z.enum(GROUP_ACTIVITY).default('unknown'),
    memberCount: z.number().int().min(0).max(1_000_000_000).nullable().default(null),
    minDaysBetweenPosts: z.number().int().min(1).max(365).nullable().default(null),
  })
  .superRefine((g, ctx) => {
    const k = groupUrlKey(g.url);
    if (!k)
      ctx.addIssue({
        code: 'custom',
        path: ['url'],
        message: 'Paste the group’s address, e.g. https://www.facebook.com/groups/…',
      });
    else if (k.kind !== g.kind)
      ctx.addIssue({
        code: 'custom',
        path: ['url'],
        message: 'This address is a group on the other platform.',
      });
  });
export type GroupInput = z.output<typeof groupInputSchema>;

/** Many group addresses at once: one per line, optionally "address, name". */
export const groupBulkSchema = z.object({
  text: z.string().max(100_000),
  brand: text(80),
  categories: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
  /** Let the AI fill in categories, countries, languages and audience afterwards. */
  categorize: z.boolean().default(false),
});

export const groupQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  kind: z.enum([...GROUP_KINDS, 'all']).default('all'),
  status: z.enum(['active', 'disabled', 'blacklisted', 'all']).default('all'),
  brand: z.string().trim().max(80).optional(),
  category: z.string().trim().max(60).optional(),
});

export const groupBulkActionSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(500),
  action: z.enum(['enable', 'disable', 'blacklist', 'unblacklist', 'delete', 'categorize']),
  reason: text(300),
});

export interface GroupStats {
  published: number;
  rejected: number;
  leads: number;
  lastPostedAt: string | null;
}

export interface GroupView {
  id: string;
  kind: GroupKind;
  name: string;
  url: string;
  brand: string | null;
  notes: string | null;
  enabled: boolean;
  blacklisted: boolean;
  blacklistReason: string | null;
  categories: string[];
  countries: string[];
  languages: string[];
  audience: string | null;
  promotion: GroupPromotion;
  rulesNote: string | null;
  membership: GroupMembership;
  permission: GroupPermission;
  activity: GroupActivity;
  memberCount: number | null;
  minDaysBetweenPosts: number | null;
  categorizedAt: string | null;
  /** Publishing in this group is paused (moderator rejection) until someone resumes it. */
  held: boolean;
  stats: GroupStats;
  createdAt: string;
  updatedAt: string;
}

export interface GroupBulkResult {
  added: number;
  /** Already in the library (same group address). */
  duplicates: { line: number; url: string; existing: string }[];
  invalid: { line: number; text: string; reason: string }[];
  categorized: number;
  /** Why AI categorising did not run or stopped (not set up, quota). */
  aiNote: string | null;
}

// ───────────── Settings: limits and account protection ─────────────

/**
 * The business's own pacing for group publications. There is deliberately no default number of
 * posts: no platform publishes a safe figure and no figure guarantees an account will not be
 * restricted, so group publishing stays off until an administrator saves these limits.
 * Limits count per platform (all companies' groups on Facebook together, LinkedIn together).
 */
export const groupLimitsSchema = z
  .object({
    maxPer24h: z.number().int().min(1).max(500),
    maxPerCampaign: z.number().int().min(1).max(2000),
    maxPerBatch: z.number().int().min(1).max(100),
    /** Between two group posts on the same platform. */
    minIntervalMinutes: z.number().int().min(1).max(1440),
    /** After a batch, the next one starts at least this long after the batch's last post. */
    batchGapMinutes: z.number().int().min(1).max(10_080),
    /** Default for groups without their own frequency. */
    minDaysPerGroup: z.number().int().min(1).max(365),
    /** The same content is not posted in the same group again within this many days. */
    duplicateWindowDays: z.number().int().min(1).max(3650),
  })
  .refine((l) => l.batchGapMinutes > l.minIntervalMinutes, {
    message: 'The pause after a batch must be longer than the gap between two posts.',
    path: ['batchGapMinutes'],
  })
  .refine((l) => l.maxPerBatch <= l.maxPer24h, {
    message: 'A batch cannot be larger than the 24-hour limit.',
    path: ['maxPerBatch'],
  });
export type GroupLimits = z.output<typeof groupLimitsSchema>;

export const socialProtectionSettingsSchema = z.object({
  /** Null until an administrator sets them: group publishing is off. */
  groupLimits: groupLimitsSchema.nullable().default(null),
  /** Groups below this relevance are not recommended. */
  minRelevance: z.number().int().min(0).max(100).default(60),
  /** Failed publications on one account (or rejected/reported group posts on one platform)
   * within 24 hours that pause publishing there. */
  pauseAfterProblems: z.number().int().min(1).max(100).default(3),
  /** Client statuses that count a lead from a group post as qualified. */
  qualifiedStatusIds: z.array(z.uuid()).max(50).default([]),
});
export type SocialProtectionSettings = z.output<typeof socialProtectionSettingsSchema>;
export const SOCIAL_PROTECTION_DEFAULTS: SocialProtectionSettings =
  socialProtectionSettingsSchema.parse({});
export const SOCIAL_PROTECTION_SETTINGS_KEY = 'social.protection';

// ───────────── Choosing groups for a post ─────────────

export const GROUP_SELECTION_MODES = ['manual', 'ai', 'eligible'] as const;
export type GroupSelectionMode = (typeof GROUP_SELECTION_MODES)[number];

/** Stored on the schedule: how groups were chosen and this campaign's own (lower) limits. */
export const groupOptionsSchema = z.object({
  mode: z.enum(GROUP_SELECTION_MODES).default('manual'),
  includeFacebook: z.boolean().default(true),
  includeLinkedin: z.boolean().default(true),
  minScore: z.number().int().min(0).max(100).nullable().default(null),
  maxPerCampaign: z.number().int().min(1).max(2000).nullable().default(null),
  maxPer24h: z.number().int().min(1).max(500).nullable().default(null),
  maxPerBatch: z.number().int().min(1).max(100).nullable().default(null),
  /** Leave out groups this content was already posted in. */
  excludePublished: z.boolean().default(true),
});
export type GroupOptions = z.output<typeof groupOptionsSchema>;

export const groupRecommendSchema = z.object({
  contentId: z.uuid(),
  options: groupOptionsSchema.default(groupOptionsSchema.parse({})),
});

/** Parts of the relevance score, each 0–100; the total weighs them as GROUP_SCORE_WEIGHTS. */
export interface GroupScoreBreakdown {
  category: number;
  audience: number;
  geography: number;
  language: number;
  activity: number;
  history: number;
}

/** How much each part counts in the 0–100 relevance score (sums to 100). */
export const GROUP_SCORE_WEIGHTS: GroupScoreBreakdown = {
  category: 35,
  audience: 15,
  geography: 20,
  language: 15,
  activity: 5,
  history: 10,
};

export interface GroupRecommendation {
  destinationId: string;
  name: string;
  kind: GroupKind;
  url: string;
  brand: string | null;
  categories: string[];
  score: number;
  breakdown: GroupScoreBreakdown;
  /** ai: category and audience judged by the AI; keywords: by matching words (AI not set up). */
  basis: 'ai' | 'keywords';
  reason: string | null;
  /** Passes every rule (permission, group rules, holds, frequency, repeats). */
  eligible: boolean;
  /** Why it is left out, when not eligible. */
  exclusion: string | null;
  /** Eligible and at or above the minimum relevance. */
  recommended: boolean;
  /** Notes that do not exclude it (moderator approval needed, promotions limited…). */
  notes: string[];
}

export interface GroupRecommendResult {
  minScore: number;
  aiUsed: boolean;
  /** Why the AI was not used (not set up, quota…), shown on the screen. */
  aiNote: string | null;
  groups: GroupRecommendation[];
}

/** Where each group post of a run goes and when, after limits and rules. */
export interface GroupRunPreview {
  configured: boolean;
  planned: { destinationId: string; name: string; kind: GroupKind; dueAt: string; score: number }[];
  dropped: { destinationId: string; name: string; reason: string }[];
}

// ───────────── Publishing holds (account protection) ─────────────

export const HOLD_KINDS = [
  'token_expired',
  'permission',
  'spam',
  'rate_limit',
  'failures',
  'warning',
  'restriction',
  'moderator_rejection',
  'manual',
] as const;
export type HoldKind = (typeof HOLD_KINDS)[number];
export type HoldScope = 'account' | 'platform' | 'destination';

export interface HoldView {
  id: string;
  scope: HoldScope;
  accountId: string | null;
  platform: string | null;
  destinationId: string | null;
  /** Account, platform or group name. */
  target: string;
  kind: HoldKind;
  message: string;
  createdAt: string;
  createdBy: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolveNote: string | null;
}

export const holdResolveSchema = z.object({
  note: z.string().trim().min(3, 'Say what was checked.').max(500),
  /** The person checked on the platform that the account (or group) can post again. */
  confirmed: z.literal(true, { message: 'Confirm that you checked the account on the platform.' }),
});

export const holdCreateSchema = z
  .object({
    scope: z.enum(['account', 'platform', 'destination']),
    accountId: z.uuid().nullable().default(null),
    platform: z.enum(GROUP_KINDS).nullable().default(null),
    destinationId: z.uuid().nullable().default(null),
    message: z.string().trim().min(3).max(500),
  })
  .refine(
    (h) =>
      (h.scope === 'account' && h.accountId) ||
      (h.scope === 'platform' && h.platform) ||
      (h.scope === 'destination' && h.destinationId),
    { message: 'Choose what to pause.', path: ['scope'] },
  );

// ───────────── Dashboard and results ─────────────

export interface GroupDashboardView {
  configured: boolean;
  limits: GroupLimits | null;
  groups: Record<
    GroupKind,
    { total: number; active: number; disabled: number; blacklisted: number }
  >;
  campaigns: {
    scheduleId: string;
    name: string;
    status: string;
    groups: number;
    nextRunAt: string | null;
  }[];
  tasks: {
    /** Pending, due later. */
    scheduled: number;
    /** Pending and due: waiting for someone to post. */
    pendingManual: number;
    held: number;
    /** Last 30 days. */
    published: number;
    rejected: number;
    skipped: number;
  };
  capacity: {
    kind: GroupKind;
    limit: number | null;
    usedLast24h: number;
    plannedNext24h: number;
    remainingNext24h: number | null;
  }[];
  next: { taskId: string; at: string; group: string; title: string | null } | null;
  holds: HoldView[];
}

export interface GroupPerformanceView {
  /** Days counted (last 90). */
  days: number;
  qualifiedConfigured: boolean;
  /** Lead automation must be on for leads to be recorded and attributed. */
  leadAutomationOn: boolean;
  groups: {
    destinationId: string;
    name: string;
    kind: GroupKind;
    published: number;
    rejected: number;
    leads: number;
    qualified: number;
    /** Leads per published post, as a percentage. */
    conversion: number | null;
  }[];
  categories: { category: string; published: number; leads: number }[];
  campaigns: { scheduleId: string; name: string; published: number; leads: number }[];
  /** By local hour (business time zone) the post was confirmed. */
  hours: { hour: number; published: number; leads: number }[];
}

/** The code put in a group post's links: "SG-" and six letters or digits (no 0/O/1/I). */
export const GROUP_REF_PATTERN = /\bSG-([A-HJ-NP-Z2-9]{6})\b/;
