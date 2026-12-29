import { z } from 'zod';

/**
 * Publishing through Buffer's GraphQL API: X (ADR 0070), TikTok and Pinterest (ADR 0071). Every
 * other platform keeps its own direct integration. Limits are the published Free plan
 * allowances (developers.buffer.com/guides/api-limits, read 2026-12-21); they are defaults an
 * administrator can change, and the CRM prefers what Buffer itself reports in its RateLimit
 * headers.
 */

/** Platforms that can publish through Buffer, with Buffer's name for each channel service. */
export const BUFFER_SERVICES = {
  x: 'twitter',
  tiktok: 'tiktok',
  pinterest: 'pinterest',
} as const;
export type BufferPlatform = keyof typeof BUFFER_SERVICES;
export const BUFFER_PLATFORMS = Object.keys(BUFFER_SERVICES) as BufferPlatform[];
export const BUFFER_PLATFORM_LABEL: Record<BufferPlatform, string> = {
  x: 'X',
  tiktok: 'TikTok',
  pinterest: 'Pinterest',
};

/** The CRM platform of a Buffer channel, or null when the CRM does not publish there with Buffer. */
export function bufferPlatformOf(service: string): BufferPlatform | null {
  return BUFFER_PLATFORMS.find((p) => BUFFER_SERVICES[p] === service) ?? null;
}

export function isBufferPlatform(platform: string): platform is BufferPlatform {
  return platform in BUFFER_SERVICES;
}

/**
 * What Buffer and the platforms take in one post (developers.buffer.com/guides/character-limits
 * and support.buffer.com, read 2026-12-22): the text, photos, and TikTok's 5 hashtags.
 */
export const BUFFER_POST_LIMITS = {
  tiktok: { text: 2200, title: 90, photos: 10, hashtags: 5 },
  pinterest: { text: 500, title: 100, photos: 1, hashtags: null },
} as const;

export const BUFFER_FREE_PLAN = {
  channels: 3,
  requestsPer15m: 150,
  requestsPer24h: 600,
  requestsPerChannel30d: 1000,
  requestsCap30d: 3000,
  pendingPerChannel: 10,
} as const;

/** The CRM's own statuses for a post going to X through Buffer. */
export const BUFFER_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'waiting_for_buffer',
  'scheduled',
  'publishing',
  'published',
  'failed',
  'paused',
  'cancelled',
  'connection_expired',
  'rate_limited',
  'requires_review',
] as const;
export type BufferStatus = (typeof BUFFER_STATUSES)[number];

/** Statuses kept by the queue table (the first three come from the post itself). */
export const BUFFER_JOB_STATUSES = BUFFER_STATUSES.slice(3) as readonly Exclude<
  BufferStatus,
  'draft' | 'pending_approval' | 'approved'
>[];
export type BufferJobStatus = (typeof BUFFER_JOB_STATUSES)[number];

/** Jobs that still use a place in Buffer's queue of scheduled posts. */
export const BUFFER_PENDING_STATUSES: readonly BufferJobStatus[] = ['scheduled', 'publishing'];
/** Jobs that are finished. */
export const BUFFER_FINAL_STATUSES: readonly BufferJobStatus[] = [
  'published',
  'failed',
  'cancelled',
];

/**
 * exact: at the chosen time (Buffer `customScheduled`, or `shareNow` once due); queue: Buffer's
 * posting schedule (`addToQueue`); next: top of Buffer's queue (`shareNext`).
 */
export const BUFFER_MODES = ['exact', 'queue', 'next'] as const;
export type BufferMode = (typeof BUFFER_MODES)[number];

/** X allows 280 weighted characters a post, 4 photos, or 1 video or GIF (docs.x.com). */
export const X_MAX_WEIGHT = 280;
export const X_MAX_PHOTOS = 4;
export const X_THREAD_MAX = 25;

export const bufferProviderOptionsSchema = z.object({
  bufferMode: z.enum(BUFFER_MODES).default('exact'),
  /** The thread's second and later posts, in order (the first is the caption). */
  thread: z
    .array(z.string().trim().min(1).max(4000))
    .max(X_THREAD_MAX - 1)
    .default([]),
  /** Pinterest: the board for this post; left out, the account's usual board. */
  pinterestBoardId: z.string().trim().min(1).max(200).nullable().optional(),
  /**
   * A caption over X's 280 characters is refused (ADR 0074) unless the person chose to send it as
   * a thread of several X posts. Only through Buffer.
   */
  longAsThread: z.boolean().default(false),
});
export type BufferProviderOptions = z.output<typeof bufferProviderOptionsSchema>;

export const socialBufferLimitsSchema = z.object({
  requestsPer15m: z.number().int().min(1).max(100_000).default(BUFFER_FREE_PLAN.requestsPer15m),
  requestsPer24h: z.number().int().min(1).max(1_000_000).default(BUFFER_FREE_PLAN.requestsPer24h),
  requestsPerChannel30d: z
    .number()
    .int()
    .min(1)
    .max(1_000_000)
    .default(BUFFER_FREE_PLAN.requestsPerChannel30d),
  requestsCap30d: z.number().int().min(1).max(10_000_000).default(BUFFER_FREE_PLAN.requestsCap30d),
  pendingPerChannel: z.number().int().min(1).max(2000).default(BUFFER_FREE_PLAN.pendingPerChannel),
  /** Posts per day for each account (Dubai day). */
  postsPerDay: z.number().int().min(1).max(100).default(5),
  /** Share of every window kept for status checks, connection tests and cancellations. */
  reservePercent: z.number().int().min(0).max(50).default(10),
  /** Usage at which channel refreshes and other optional reads stop. */
  pauseOptionalAtPercent: z.number().int().min(50).max(100).default(85),
  /** Posts are handed to Buffer this long before their time (customScheduled). */
  lookaheadMinutes: z.number().int().min(0).max(10_080).default(60),
  /** At least this many minutes between two posts on one account. */
  minGapMinutes: z.number().int().min(0).max(1440).default(10),
  /** The same text is not posted to the same account again within this many hours. */
  duplicateWindowHours: z.number().int().min(0).max(8760).default(72),
});
export type SocialBufferLimits = z.output<typeof socialBufferLimitsSchema>;

export function bufferLimits(raw: unknown): SocialBufferLimits {
  const r = socialBufferLimitsSchema.safeParse(raw ?? {});
  return r.success ? r.data : socialBufferLimitsSchema.parse({});
}

/** With Free Plan Protection on, no limit may go above the Free plan's. */
export function protectedLimits(l: SocialBufferLimits, freePlan: boolean): SocialBufferLimits {
  if (!freePlan) return l;
  const f = BUFFER_FREE_PLAN;
  return {
    ...l,
    requestsPer15m: Math.min(l.requestsPer15m, f.requestsPer15m),
    requestsPer24h: Math.min(l.requestsPer24h, f.requestsPer24h),
    requestsPerChannel30d: Math.min(l.requestsPerChannel30d, f.requestsPerChannel30d),
    requestsCap30d: Math.min(l.requestsCap30d, f.requestsCap30d),
    pendingPerChannel: Math.min(l.pendingPerChannel, f.pendingPerChannel),
  };
}

const KEY = z
  .string()
  .trim()
  .min(10, 'Paste the whole API key.')
  .max(2000)
  .regex(/^[\x21-\x7e]+$/, 'The key has spaces or characters an API key cannot have.');

export const socialBufferSettingsSchema = z.object({
  enabled: z.boolean(),
  /** A new key; leave out to keep the saved one. */
  apiKey: KEY.optional(),
  keyExpiresAt: z.iso.datetime({ offset: true }).nullable().default(null),
  /** The Buffer organization to use (from Test Connection). */
  bufferOrgId: z.string().trim().min(1).max(200).nullable().default(null),
  limits: socialBufferLimitsSchema.default(socialBufferLimitsSchema.parse({})),
  freePlanProtection: z.boolean().default(true),
  /** The version shown; 0 when nothing is saved yet. */
  version: z.number().int().min(0).optional(),
});

export const socialBufferTestSchema = z.object({
  /** Test this key before saving it; leave out to test the saved one. */
  apiKey: KEY.optional(),
});

export const socialBufferChannelSchema = z.object({
  authorized: z.boolean(),
  /**
   * Link the channel to an account of its platform already in Social media (an X account
   * connected with X's own API, say); left out, a new account is added that publishes through
   * Buffer.
   */
  accountId: z.uuid().nullable().default(null),
  allowedUserIds: z.array(z.uuid()).max(500).default([]),
  /** Pinterest: the board Pins go to unless a post names another; left out keeps the saved one. */
  defaultBoardId: z.string().trim().min(1).max(200).nullable().optional(),
});

export const socialAccountProviderSchema = z.object({
  publishVia: z.enum(['direct', 'buffer']),
});

export const socialBufferPauseSchema = z.object({
  reason: z.string().trim().max(300).nullable().default(null),
});

export const socialBufferJobsQuerySchema = z.object({
  status: z.enum([...BUFFER_JOB_STATUSES, 'open', 'problems', 'all']).default('open'),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export const socialBufferJobActionSchema = z.object({
  action: z.enum(['retry', 'cancel', 'approve', 'edit']),
  version: z.number().int().positive(),
  /** edit: the new text (scheduled or waiting posts). */
  text: z.string().trim().min(1).max(4000).optional(),
  /** edit: a new time (exact-time posts only). */
  dueAt: z.iso.datetime({ offset: true }).optional(),
});

export interface BufferBoard {
  /** Pinterest's own id of the board (Buffer: `serviceId`). */
  id: string;
  name: string;
}

export interface SocialBufferChannelView {
  id: string;
  channelId: string;
  service: string;
  /** The CRM platform it publishes to, or null when the CRM does not use it. */
  platform: BufferPlatform | null;
  name: string;
  displayName: string | null;
  avatar: string | null;
  isDisconnected: boolean;
  isLocked: boolean;
  isQueuePaused: boolean;
  authorized: boolean;
  accountId: string | null;
  accountName: string | null;
  allowedUserIds: string[];
  /** Pinterest boards of this channel, and the one Pins go to by default. */
  boards: BufferBoard[];
  defaultBoardId: string | null;
  remotePending: number | null;
  fetchedAt: string;
}

export type UsageLevel = 'ok' | 'notice' | 'warning' | 'critical';

/** 70 %, 85 % and 95 % of the allowance (ADR 0070). */
export function usageLevel(percent: number): UsageLevel {
  if (percent >= 95) return 'critical';
  if (percent >= 85) return 'warning';
  if (percent >= 70) return 'notice';
  return 'ok';
}

export interface BufferWindowUsage {
  window: '15m' | '24h' | '30d';
  used: number;
  limit: number;
  /** What Buffer reported as left, when it did. */
  providerRemaining: number | null;
  /** When Buffer said the window resets. */
  resetsAt: string | null;
  remaining: number;
  percent: number;
  level: UsageLevel;
}

export interface SocialBufferUsageView {
  windows: BufferWindowUsage[];
  level: UsageLevel;
  /** Optional reads (channel refresh) are paused near the limit. */
  optionalPaused: boolean;
  /** Nothing new is sent to Buffer until a window resets. */
  sendingPaused: boolean;
  queue: { waiting: number; scheduled: number; delayed: number; review: number };
  publishedToday: number;
  publishedMonth: number;
  failed30d: number;
  nextPublication: string | null;
}

export interface SocialBufferView {
  configured: boolean;
  enabled: boolean;
  keyHint: string | null;
  keyExpiresAt: string | null;
  /** Days until the key expires (negative once expired), null without a date. */
  keyExpiresInDays: number | null;
  bufferAccountName: string | null;
  bufferOrgId: string | null;
  bufferOrgName: string | null;
  status: 'not_configured' | 'connected' | 'invalid_key' | 'expired' | 'error';
  /** green, amber or red on the connection card. */
  health: 'green' | 'amber' | 'red';
  statusMessage: string | null;
  lastTestedAt: string | null;
  channelsFetchedAt: string | null;
  paused: boolean;
  pausedReason: string | null;
  blockedUntil: string | null;
  blockedReason: string | null;
  limits: SocialBufferLimits;
  /** The limits in force (Free Plan Protection applied). */
  effectiveLimits: SocialBufferLimits;
  freePlanProtection: boolean;
  channels: SocialBufferChannelView[];
  /** X, TikTok and Pinterest accounts in Social media and how each publishes. */
  accounts: {
    id: string;
    platform: BufferPlatform;
    name: string;
    handle: string | null;
    pictureUrl: string | null;
    publishVia: 'direct' | 'buffer';
    hasDirectToken: boolean;
  }[];
  usage: SocialBufferUsageView;
  version: number;
  can: { manage: boolean; approve: boolean };
}

export interface SocialBufferTestView {
  ok: boolean;
  message: string;
  accountName: string | null;
  organizations: { id: string; name: string }[];
}

export interface SocialBufferJobView {
  id: string;
  postId: string;
  title: string;
  accountId: string;
  accountName: string;
  platform: BufferPlatform;
  status: BufferStatus;
  mode: BufferMode;
  dueAt: string;
  bufferDueAt: string | null;
  text: string;
  thread: string[];
  media: number;
  bufferPostId: string | null;
  externalUrl: string | null;
  attempts: number;
  note: string | null;
  delayed: boolean;
  lastError: string | null;
  errorCode: string | null;
  submittedAt: string | null;
  publishedAt: string | null;
  updatedAt: string;
  version: number;
}

export interface SocialBufferJobsView {
  jobs: SocialBufferJobView[];
  /** Approved posts for Buffer accounts that are not in the queue yet (beyond the lookahead). */
  upcoming: {
    postId: string;
    title: string;
    accountName: string;
    status: 'draft' | 'pending_approval' | 'approved';
    dueAt: string;
  }[];
  total: number;
  page: number;
}

const URL_RE = /\bhttps?:\/\/[^\s<>()]+[^\s<>().,!?;:'"]/gi;

const EMOJI_RE =
  /\p{RI}\p{RI}|[0-9#*]\uFE0F?\u20E3|(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)[\uFE0F\p{EMod}]*(?:\u200D\p{Extended_Pictographic}[\uFE0F\p{EMod}]*)*/gu;

/**
 * X's weighted length (docs.x.com "Counting characters", twitter-text v3): every link counts as
 * 23 characters; characters up to U+10FF (Latin, Arabic and the like) and some punctuation count
 * once, everything else (CJK) twice. An emoji counts 2 however many code points make it up (skin
 * tones, flags, families).
 */
export function xWeightedLength(text: string): number {
  let n = 0;
  const plain = text
    .normalize('NFC')
    .replace(URL_RE, () => {
      n += 23;
      return '';
    })
    .replace(EMOJI_RE, () => {
      n += 2;
      return '';
    });
  for (const ch of plain) {
    const cp = ch.codePointAt(0) ?? 0;
    const light =
      (cp >= 0 && cp <= 4351) ||
      (cp >= 8192 && cp <= 8205) ||
      (cp >= 8208 && cp <= 8223) ||
      (cp >= 8242 && cp <= 8247);
    n += light ? 1 : 2;
  }
  return n;
}

/** Pieces of `text` at one level: paragraphs, lines, sentences, then words. */
const SPLITS: { re: RegExp; join: string }[] = [
  { re: /\n\s*\n/, join: '\n\n' },
  { re: /\n/, join: '\n' },
  { re: /(?<=[.!?\u061F\u06D4])\s+/, join: ' ' },
  { re: /\s+/, join: ' ' },
];

function pack(text: string, level: number, max: number): string[] {
  const t = text.trim();
  if (!t) return [];
  if (xWeightedLength(t) <= max) return [t];
  const split = SPLITS[level];
  if (!split) {
    // One word longer than a post: cut it.
    const out: string[] = [];
    let cur = '';
    for (const ch of t) {
      if (xWeightedLength(cur + ch) > max) {
        out.push(cur);
        cur = '';
      }
      cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }
  const parts: string[] = [];
  let cur = '';
  for (const piece of t
    .split(split.re)
    .map((x) => x.trim())
    .filter(Boolean)) {
    const next = cur ? `${cur}${split.join}${piece}` : piece;
    if (xWeightedLength(next) <= max) {
      cur = next;
      continue;
    }
    if (cur) parts.push(cur);
    if (xWeightedLength(piece) <= max) cur = piece;
    else {
      const smaller = pack(piece, level + 1, max);
      cur = smaller.pop() ?? '';
      parts.push(...smaller);
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

/**
 * A caption as X posts (ADR 0070): as it is when it fits in 280 characters, otherwise a thread
 * cut between paragraphs, then lines, sentences and words. Paragraphs repeated word for word
 * (the hashtags and links a caption carries twice) are kept once.
 */
export function xThread(text: string, max = X_MAX_WEIGHT): string[] {
  if (xWeightedLength(text.trim()) <= max) return text.trim() ? [text.trim()] : [];
  const seen = new Set<string>();
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => {
      if (!p || seen.has(p)) return false;
      seen.add(p);
      return true;
    });
  return pack(paragraphs.join('\n\n'), 0, max);
}

/**
 * Why this caption cannot go to X (ADR 0074), or null. X counts 280 weighted characters a post:
 * links count 23, emoji and Arabic by X's own weights. `threads`: the account publishes through
 * Buffer and the person chose to send long captions as a thread.
 */
export function xCaptionProblem(caption: string, opts: { threads: boolean }): string | null {
  const w = xWeightedLength(caption.trim());
  if (w <= X_MAX_WEIGHT) return null;
  if (!opts.threads)
    return `The X post is ${String(w)} characters with its links and hashtags; X allows ${String(X_MAX_WEIGHT)}. Shorten it by ${String(w - X_MAX_WEIGHT)}.`;
  const parts = xThread(caption).length;
  return parts > X_THREAD_MAX
    ? `The caption needs ${String(parts)} X posts; a thread can have at most ${String(X_THREAD_MAX)}.`
    : null;
}

/** Why an X post cannot go through Buffer as it is, or an empty list. */
export function xPostProblems(input: {
  text: string;
  thread: string[];
  photos: number;
  videos: number;
  videoBytes?: number | null;
}): string[] {
  const out: string[] = [];
  const posts = [input.text, ...input.thread];
  if (!input.text.trim() && !input.photos && !input.videos) out.push('The post is empty.');
  posts.forEach((p, i) => {
    const w = xWeightedLength(p);
    if (w > X_MAX_WEIGHT)
      out.push(
        `${i === 0 ? 'The post' : `Thread post ${String(i + 1)}`} is ${String(w)} characters; X allows ${String(X_MAX_WEIGHT)} (links count as 23).`,
      );
  });
  if (posts.length > X_THREAD_MAX)
    out.push(`A thread can have at most ${String(X_THREAD_MAX)} posts.`);
  if (input.photos > X_MAX_PHOTOS) out.push(`X allows at most ${String(X_MAX_PHOTOS)} photos.`);
  if (input.photos && input.videos) out.push('X does not mix photos and a video in one post.');
  if (input.videos > 1) out.push('X allows one video a post.');
  // Buffer accepts videos up to 1 GB; X itself takes up to 512 MB for most accounts.
  if (input.videoBytes && input.videoBytes > 512 * 1024 * 1024)
    out.push('The video is larger than the 512 MB X accepts.');
  return out;
}

const HASHTAG_RE = /#[\p{L}\p{N}_]+/gu;

/** `text` cut to `max` characters after a paragraph, line, sentence or word that still fits. */
function cutAt(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max + 1);
  for (const re of [/\n\s*\n/g, /\n/g, /(?<=[.!?\u061F\u06D4])\s/g, /\s/g]) {
    const at = [...head.matchAll(re)].at(-1)?.index ?? 0;
    // A break too early would throw most of the caption away: try the next smaller one.
    if (at >= max * 0.6) return head.slice(0, at).trimEnd();
  }
  // No break near the end: cut between characters, never inside an emoji.
  return text
    .slice(0, max)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd();
}

/**
 * A caption as TikTok or Pinterest takes it (ADR 0071): as it is when it fits; otherwise repeated
 * paragraphs are kept once, TikTok keeps its first 5 hashtags, and the rest is cut at a
 * paragraph, line, sentence or word.
 */
export function bufferCaption(platform: 'tiktok' | 'pinterest', caption: string): string {
  const limit = BUFFER_POST_LIMITS[platform];
  let text = caption.trim();
  if (limit.hashtags !== null) {
    let n = 0;
    const max = limit.hashtags;
    text = text
      .replace(HASHTAG_RE, (tag) => (++n > max ? '' : tag))
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  if (text.length <= limit.text) return text;
  const once = [...new Set(text.split(/\n\s*\n/).map((p) => p.trim()))].filter(Boolean);
  return cutAt(once.join('\n\n'), limit.text);
}

/** Why a post cannot go to this platform through Buffer as it is, or an empty list. */
export function bufferPostProblems(
  platform: BufferPlatform,
  input: { text: string; thread: string[]; photos: number; videos: number; board?: string | null },
): string[] {
  if (platform === 'x') return xPostProblems(input);
  const out: string[] = [];
  const limit = BUFFER_POST_LIMITS[platform];
  const label = BUFFER_PLATFORM_LABEL[platform];
  if (input.text.length > limit.text)
    out.push(
      `The post is ${String(input.text.length)} characters; ${label} allows ${String(limit.text)}.`,
    );
  if (!input.photos && !input.videos) out.push(`${label} needs a photo or a video.`);
  if (input.photos && input.videos) out.push(`${label} does not mix photos and a video.`);
  if (input.videos > 1) out.push(`${label} allows one video a post.`);
  if (input.photos > limit.photos)
    out.push(`${label} allows at most ${String(limit.photos)} photo(s) through Buffer.`);
  if (platform === 'pinterest') {
    if (!input.text.trim()) out.push('Pinterest needs a description.');
    if (!input.board)
      out.push(
        'Choose the Pinterest board in Settings > Social media > Publishing through Buffer, then press Try again.',
      );
  }
  return out;
}
