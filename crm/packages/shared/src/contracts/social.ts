import { z } from 'zod';
import { isTimeZone } from './appointments.js';

/**
 * Social media (ADR 0047, docs/integrations/social-media.md): connected accounts, one inbox for
 * their DMs and comments, and AI-drafted posts that people approve before they publish.
 */

export const SOCIAL_PLATFORMS = [
  'facebook',
  'instagram',
  'tiktok',
  'snapchat',
  'youtube',
  'linkedin',
  'x',
  'pinterest',
] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

/**
 * How an account is connected: a Meta Page token, the platform's sign-in, the business's own
 * Buffer account (ADR 0071), or not possible yet.
 */
export type SocialConnectKind = 'meta_page' | 'via_facebook' | 'oauth' | 'buffer' | 'unavailable';

export interface SocialPlatformInfo {
  label: string;
  connect: SocialConnectKind;
  /** Private messages come into the inbox and can be answered. */
  dms: boolean;
  /** Comments come into the inbox and can be answered. */
  comments: boolean;
  /** Approved posts with an image publish automatically. */
  publish: boolean;
  /**
   * Library videos publish automatically, though text and photo posts cannot (YouTube, whose API
   * uploads videos only; ADR 0068).
   */
  publishVideo?: boolean;
  /** The image size the AI cuts for this platform (the platform's recommended feed size). */
  image: { width: number; height: number };
  /** Longest caption the platform takes. */
  captionMax: number;
  /** Plain-language limit shown on the settings screen (English; the screen translates by key). */
  limitKey: string;
}

/**
 * What each platform's official API allows a business today (checked 2026-12-04; sources in
 * docs/integrations/social-media.md). Never claim more than this.
 */
export const SOCIAL_PLATFORM_INFO: Record<SocialPlatform, SocialPlatformInfo> = {
  facebook: {
    label: 'Facebook',
    connect: 'meta_page',
    dms: true,
    comments: true,
    publish: true,
    image: { width: 1080, height: 1350 },
    captionMax: 5000,
    limitKey: 'facebook',
  },
  instagram: {
    label: 'Instagram',
    connect: 'via_facebook',
    dms: true,
    comments: true,
    publish: true,
    image: { width: 1080, height: 1350 },
    captionMax: 2200,
    limitKey: 'instagram',
  },
  linkedin: {
    label: 'LinkedIn',
    connect: 'oauth',
    dms: false,
    comments: true,
    publish: true,
    image: { width: 1200, height: 1200 },
    captionMax: 3000,
    limitKey: 'linkedin',
  },
  x: {
    label: 'X (Twitter)',
    connect: 'oauth',
    dms: true,
    comments: true,
    publish: true,
    image: { width: 1600, height: 900 },
    captionMax: 280,
    limitKey: 'x',
  },
  youtube: {
    label: 'YouTube',
    connect: 'oauth',
    dms: false,
    comments: true,
    publish: false,
    publishVideo: true,
    image: { width: 1280, height: 720 },
    captionMax: 5000,
    limitKey: 'youtube',
  },
  tiktok: {
    label: 'TikTok',
    connect: 'buffer',
    dms: false,
    comments: false,
    publish: true,
    image: { width: 1080, height: 1920 },
    captionMax: 2200,
    limitKey: 'tiktok',
  },
  snapchat: {
    label: 'Snapchat',
    connect: 'unavailable',
    dms: false,
    comments: false,
    publish: false,
    image: { width: 1080, height: 1920 },
    captionMax: 250,
    limitKey: 'snapchat',
  },
  pinterest: {
    label: 'Pinterest',
    connect: 'buffer',
    dms: false,
    comments: false,
    publish: true,
    image: { width: 1000, height: 1500 },
    captionMax: 500,
    limitKey: 'pinterest',
  },
};

export const OAUTH_PLATFORMS = SOCIAL_PLATFORMS.filter(
  (p) => SOCIAL_PLATFORM_INFO[p].connect === 'oauth',
);
export const PUBLISH_PLATFORMS = SOCIAL_PLATFORMS.filter((p) => SOCIAL_PLATFORM_INFO[p].publish);

// ───────────── Accounts and setup ─────────────

export const socialMetaConnectSchema = z.object({
  pageId: z
    .string()
    .trim()
    .regex(/^\d{5,25}$/, 'Enter the Page id (digits only).'),
  /** Trimmed only: the CRM uses exactly this token and never swaps it for another one. */
  accessToken: z
    .string()
    .trim()
    .min(20, 'Paste the Page access token.')
    .max(1000)
    .refine((t) => !/\s/.test(t), {
      message:
        'The token has a space or line break inside it. Paste only the token itself, without "Bearer" or other text.',
    }),
});

/** `POST /social/setup/meta/pages`: which Pages a pasted token can connect (ADR 0056). */
export const socialMetaPagesSchema = z.object({
  accessToken: socialMetaConnectSchema.shape.accessToken,
});

export interface SocialMetaPagesView {
  /** `page`: the token is a Page token. `user`: a User or System User token. */
  kind: 'page' | 'user';
  /** A User token was exchanged for a long-lived one with the saved Meta app. */
  exchanged: boolean;
  /** The Meta app (App ID and App Secret) is saved, so User tokens can be made long-lived. */
  appSaved: boolean;
  pages: { id: string; name: string }[];
}

/** The Meta calls the Page token check makes, one result each (`POST /social/setup/meta/check`). */
export const META_CHECK_STEPS = [
  'me',
  'token',
  'page',
  'subscribe',
  'conversations',
  'posts',
  'comments',
  // The Instagram account reached through the Page (ADR 0057).
  'ig_link',
  'ig_profile',
  'ig_publish',
  'ig_messages',
  'ig_comments',
] as const;
export type MetaCheckStepId = (typeof META_CHECK_STEPS)[number];

export interface MetaCheckStep {
  id: MetaCheckStepId;
  /** The call made, without any token, e.g. `GET /me?fields=id,name`. */
  request: string;
  /** passed; failed (blocks connecting); warning (connects, but this feature will not work); skipped. */
  result: 'passed' | 'failed' | 'warning' | 'skipped';
  /** HTTP status and Meta's error code and subcode when Meta said no. */
  status: number | null;
  code: number | null;
  subcode: number | null;
  fbtraceId: string | null;
  /** What happened, safe to show: never contains the token. */
  message: string;
}

export interface MetaCheckView {
  ok: boolean;
  graphVersion: string;
  pageId: string;
  /** From `GET /me` and `debug_token`: PAGE, USER, SYSTEM_USER, APP, or null when unknown. */
  tokenType: string | null;
  /** `GET /me` id and name: a Page token answers with the Page itself. */
  tokenSubject: { id: string; name: string } | null;
  /** ISO time, 'never', or null when Meta did not say. */
  expiresAt: string | null;
  dataAccessExpiresAt: string | null;
  scopes: string[] | null;
  missingScopes: string[];
  steps: MetaCheckStep[];
}

/**
 * `POST /social/setup/accounts/:id/reconnect` (ADR 0057): the saved Page token re-checked, the
 * Page's webhooks subscribed again, and its Instagram account rediscovered and checked.
 */
export interface SocialReconnectView {
  accounts: SocialAccountView[];
  /** The Facebook Page check. */
  check: MetaCheckView;
  /** The Instagram check, or null when the Page has no Instagram account. */
  instagram: MetaCheckView | null;
  /** Publishing pauses for an expired sign-in that were lifted because the checks passed. */
  holdsResolved: number;
}

/** `POST /social/setup/meta`: the accounts saved and the check that let them in. */
export interface SocialMetaConnectView {
  accounts: SocialAccountView[];
  check: MetaCheckView;
}

/**
 * A developer app. `kind: 'profile'` is LinkedIn's second app, with Share on LinkedIn and Sign In
 * with LinkedIn using OpenID Connect, that posts to the person's own profile (ADR 0069).
 */
export const socialOAuthAppSchema = z
  .object({
    platform: z.enum(['linkedin', 'x', 'youtube']),
    kind: z.enum(['default', 'profile']).default('default'),
    clientId: z.string().trim().min(3).max(300),
    /** Empty keeps the saved secret. */
    clientSecret: z.string().trim().max(500).optional(),
  })
  .refine((v) => v.kind === 'default' || v.platform === 'linkedin', {
    path: ['kind'],
    message: 'Only LinkedIn has a personal-profile app.',
  });

/** The sign-in routes: each OAuth platform, plus LinkedIn's personal-profile route. */
export const OAUTH_ROUTES = ['linkedin', 'linkedin_profile', 'x', 'youtube'] as const;
export type OAuthRoute = (typeof OAUTH_ROUTES)[number];

export const socialAccountPatchSchema = z.object({ enabled: z.boolean() });

export interface SocialAccountView {
  id: string;
  platform: SocialPlatform;
  externalId: string;
  name: string;
  handle: string | null;
  pictureUrl: string | null;
  enabled: boolean;
  /**
   * Messages and comments reach the CRM (webhook subscribed, or read on a timer) and the platform
   * has not refused the sign-in since it was last verified. Instagram also needs its Page's token.
   */
  receiving: boolean;
  /** A LinkedIn personal profile (ADR 0069): the CRM posts there but cannot read its comments. */
  linkedinProfile: boolean;
  /** The platform refused the sign-in (expired or revoked token) and it was not verified since. */
  authFailed: boolean;
  /** Instagram: the Facebook Page account whose token it uses. */
  parentId: string | null;
  /** When Check connection last passed for this account. */
  verifiedAt: string | null;
  tokenExpiresAt: string | null;
  /**
   * When the account must be connected again (ADR 0074). `unknown`: the platform renews the access
   * token but does not say when the sign-in itself ends.
   */
  signIn: { state: 'ok' | 'unknown' | 'expiring' | 'expired'; expiresAt: string | null };
  lastError: string | null;
  lastErrorAt: string | null;
  connectedAt: string;
  /** `buffer` when the account publishes through Buffer: X (ADR 0070), TikTok, Pinterest (ADR 0071). */
  publishVia: 'direct' | 'buffer';
}

export interface SocialSetupView {
  accounts: SocialAccountView[];
  /** OAuth apps saved per platform (client id only; the secret never leaves the server). */
  apps: {
    platform: SocialPlatform;
    kind: 'default' | 'profile';
    clientId: string;
    updatedAt: string;
  }[];
  /**
   * The address to enter as the OAuth redirect (callback) URL in each developer app, by sign-in
   * route (`linkedin_profile` for LinkedIn's personal-profile app).
   */
  redirectUrls: Record<string, string>;
  ai: SocialAiSettingsView;
  can: { manage: boolean };
}

// ───────────── AI settings ─────────────

export const SOCIAL_TEXT_PROVIDERS = ['anthropic', 'openai', 'gemini'] as const;
export type SocialTextProvider = (typeof SOCIAL_TEXT_PROVIDERS)[number];

/**
 * Where post photos come from: `none` means people upload their own photos (no AI photos, no
 * cost); `openai` draws them with the OpenAI image model, a paid service the admin must choose.
 */
export const SOCIAL_IMAGE_PROVIDERS = ['none', 'openai'] as const;
export type SocialImageProvider = (typeof SOCIAL_IMAGE_PROVIDERS)[number];

/**
 * Gemini text models that Google's free tier covers (Gemini Developer API pricing page, checked
 * 2026-12-12: "Free of charge" for text input and output, usable with generateContent). Live,
 * speech and image models are left out. When Google changes the free tier, change this list.
 */
export const GEMINI_FREE_TIER_MODELS = [
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite' },
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash (preview)' },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite' },
] as const;
export const GEMINI_DEFAULT_MODEL = 'gemini-3.8-flash';

export function isGeminiFreeTierModel(model: string): boolean {
  return GEMINI_FREE_TIER_MODELS.some((m) => m.id === model);
}

/** Company details for AI posts (ADR 0061). The logo is uploaded on its own. */
export const socialAiBrandSchema = z.object({
  companyName: z.string().trim().max(120).default(''),
  website: z
    .string()
    .trim()
    .max(300)
    .refine((v) => !v || /^https?:\/\/[^\s]+$/i.test(v), 'Use a full https:// address.')
    .default(''),
  whatsappNumbers: z
    .array(
      z
        .string()
        .trim()
        .regex(/^\+?[0-9 ()-]{6,24}$/, 'Use a phone number such as +971 50 123 4567.'),
    )
    .max(10)
    .default([]),
  /** Any other line the AI may add (address, email, licence number). */
  contactLine: z.string().trim().max(300).default(''),
});
export type SocialAiBrand = z.output<typeof socialAiBrandSchema>;
export const SOCIAL_AI_BRAND_DEFAULTS: SocialAiBrand = socialAiBrandSchema.parse({});

/** OpenAI text models offered on AI settings, cheapest last (prices: ADR 0061). */
export const OPENAI_TEXT_MODELS = [
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra (recommended)' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol (higher quality)' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna (lowest cost)' },
] as const;
export const OPENAI_IMAGE_MODELS = [
  { id: 'gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst (recommended)' },
  { id: 'gpt-image-2.6-flare', label: 'GPT Image 2.6 Flare' },
] as const;

export const socialAiSettingsSchema = z
  .object({
    textProvider: z.enum(SOCIAL_TEXT_PROVIDERS),
    textModel: z.string().trim().min(2).max(100),
    imageModel: z.string().trim().min(2).max(100),
    /** Left out keeps the saved choice (or, never saved: AI photos when an OpenAI key is saved). */
    imageProvider: z.enum(SOCIAL_IMAGE_PROVIDERS).optional(),
    /** Empty keeps the saved key; null removes it. */
    anthropicKey: z.string().trim().max(300).nullable().optional(),
    openaiKey: z.string().trim().max(300).nullable().optional(),
    geminiKey: z.string().trim().max(300).nullable().optional(),
    /** How the business sounds, what it sells, what to avoid. */
    brandVoice: z.string().trim().max(3000).default(''),
    /** Visual style for images (colours, people, settings). */
    imageStyle: z.string().trim().max(1000).default(''),
    /** en, ar, or both (English then Arabic). */
    language: z.enum(['en', 'ar', 'both']).default('en'),
    hashtags: z.string().trim().max(500).default(''),
    /** Plans are drafted this many hours before their time. */
    prepareHours: z.number().int().min(1).max(336).default(48),
    /**
     * The business's details the AI reuses in every post and picture (ADR 0061): its name,
     * website and registered WhatsApp numbers. Left out keeps what is saved.
     */
    brand: socialAiBrandSchema.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.textProvider === 'gemini' && !isGeminiFreeTierModel(v.textModel))
      ctx.addIssue({
        code: 'custom',
        path: ['textModel'],
        message: "Choose a Gemini model that Google's free tier covers.",
      });
  });
export type SocialAiSettingsInput = z.input<typeof socialAiSettingsSchema>;

export interface SocialAiSettingsView {
  textProvider: SocialTextProvider;
  textModel: string;
  imageModel: string;
  imageProvider: SocialImageProvider;
  hasAnthropicKey: boolean;
  hasOpenaiKey: boolean;
  hasGeminiKey: boolean;
  brandVoice: string;
  imageStyle: string;
  language: 'en' | 'ar' | 'both';
  hashtags: string;
  prepareHours: number;
  brand: SocialAiBrand;
  /** A logo is saved for AI pictures. */
  hasLogo: boolean;
  /**
   * Text and AI photos can be made (keys present for the chosen providers). Image is false when
   * AI photos are off: people then upload their own.
   */
  ready: { text: boolean; image: boolean };
}

/** OpenAI is the recommended provider for both captions and pictures (ADR 0061). */
export const SOCIAL_AI_DEFAULTS = {
  textProvider: 'openai',
  textModel: 'gpt-6.1-terra',
  imageModel: 'gpt-image-2.6-sunburst',
  imageProvider: 'none',
  brandVoice: '',
  imageStyle: '',
  language: 'en',
  hashtags: '',
  prepareHours: 48,
} as const;

// ───────────── Inbox ─────────────

export const SOCIAL_THREAD_KINDS = ['dm', 'comment'] as const;
export type SocialThreadKind = (typeof SOCIAL_THREAD_KINDS)[number];

export const socialThreadQuerySchema = z.object({
  kind: z.enum(SOCIAL_THREAD_KINDS).optional(),
  status: z.enum(['open', 'resolved']).default('open'),
  platform: z.enum(SOCIAL_PLATFORMS).optional(),
  /** mine, unassigned or all (managers). */
  view: z.enum(['mine', 'unassigned', 'all']).default('all'),
  q: z.string().trim().max(100).optional(),
});

export const socialReplySchema = z.object({ text: z.string().trim().min(1).max(4000) });

export const socialAssignSchema = z.object({
  /** One or more consultants; empty takes it back to the managers' queue. */
  userIds: z.array(z.uuid()).max(5),
});

export const socialThreadStatusSchema = z.object({ status: z.enum(['open', 'resolved']) });

export interface SocialThreadView {
  id: string;
  kind: SocialThreadKind;
  platform: SocialPlatform;
  accountId: string;
  accountName: string;
  participantName: string | null;
  participantHandle: string | null;
  postUrl: string | null;
  postPreview: string | null;
  status: 'open' | 'resolved';
  assignees: { id: string; name: string }[];
  lastMessageAt: string | null;
  lastPreview: string | null;
  lastDirection: 'inbound' | 'outbound' | null;
  unreadCount: number;
}

export interface SocialMessageView {
  id: string;
  direction: 'inbound' | 'outbound';
  authorName: string | null;
  text: string;
  media: { type: string; url: string }[];
  sentBy: string | null;
  status: 'received' | 'sending' | 'sent' | 'failed';
  error: string | null;
  sentAt: string;
}

/**
 * What happens to a Messenger or Instagram reply now (ADR 0060): `human_agent` more than 24 hours
 * after their last message (sent with Meta's HUMAN_AGENT tag, allowed for 7 days),
 * `human_agent_expired` after 7 days, `not_written` when they never wrote.
 */
export type SocialReplyNote = 'human_agent' | 'human_agent_expired' | 'not_written';

export interface SocialThreadDetail {
  thread: SocialThreadView;
  messages: SocialMessageView[];
  /** Why a reply cannot be sent at all (the platform has no API for it), or null. */
  replyBlocked: string | null;
  /**
   * What will happen to a reply now, or null: after Messenger's and Instagram's 24 hours it goes
   * with Meta's HUMAN_AGENT tag and Meta decides (ADR 0060).
   */
  replyNote: SocialReplyNote | null;
  can: { reply: boolean; assign: boolean };
}

// ───────────── Posts and plans ─────────────

export const SOCIAL_POST_STATUSES = [
  'generating',
  'draft_failed',
  'awaiting_approval',
  'scheduled',
  'publishing',
  'published',
  'partly_published',
  'failed',
  'rejected',
  /** Library posts that only go to manual destinations (ADR 0051). */
  'manual',
] as const;
export type SocialPostStatus = (typeof SOCIAL_POST_STATUSES)[number];

export const socialPostInputSchema = z.object({
  brief: z.string().trim().min(5, 'Say what the post is about.').max(2000),
  accountIds: z.array(z.uuid()).min(1, 'Choose at least one account.').max(20),
  scheduledFor: z.iso.datetime({ offset: true }),
  withImage: z.boolean().default(true),
});

export const socialPostPatchSchema = z.object({
  version: z.number().int().positive(),
  scheduledFor: z.iso.datetime({ offset: true }).optional(),
  /** Per target (account) caption edits. */
  captions: z
    .array(z.object({ targetId: z.uuid(), caption: z.string().max(5000) }))
    .max(20)
    .optional(),
  /**
   * Sends a draft whose AI drafting stopped (for example Gemini's free quota ran out) for
   * approval with the captions people wrote themselves.
   */
  submit: z.boolean().optional(),
});

/** Multipart fields that come with an uploaded post photo. */
export const socialPostPhotoFieldsSchema = z.object({
  version: z.coerce.number().int().positive(),
});

/** Largest own photo accepted for a post (bytes). */
export const SOCIAL_PHOTO_MAX_BYTES = 15 * 1024 * 1024;

export const socialPostDecisionSchema = z.object({
  version: z.number().int().positive(),
  decision: z.enum(['approve', 'reject']),
  reason: z.string().trim().max(500).optional(),
});

export const socialPostQuerySchema = z.object({
  status: z.enum(['waiting', 'upcoming', 'done', 'all']).default('all'),
});

export interface SocialPostTargetView {
  id: string;
  accountId: string;
  accountName: string;
  platform: SocialPlatform;
  caption: string;
  captionMax: number;
  hasImage: boolean;
  /** The photo was uploaded by staff rather than drawn by the AI. */
  ownPhoto: boolean;
  width: number | null;
  height: number | null;
  status: 'pending' | 'published' | 'failed' | 'skipped';
  url: string | null;
  error: string | null;
  publishedAt: string | null;
}

export interface SocialPostView {
  id: string;
  status: SocialPostStatus;
  source: 'manual' | 'plan';
  planName: string | null;
  brief: string;
  withImage: boolean;
  scheduledFor: string;
  error: string | null;
  createdBy: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  rejectReason: string | null;
  targets: SocialPostTargetView[];
  version: number;
  createdAt: string;
}

export interface SocialPostsView {
  posts: SocialPostView[];
  /** Accounts that can publish (enabled, on a platform that allows it). */
  accounts: { id: string; name: string; platform: SocialPlatform }[];
  aiReady: { text: boolean; image: boolean };
  can: { create: boolean; approve: boolean };
}

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, e.g. 10:30.');

export const socialPlanInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean().default(true),
  weekdays: z
    .array(z.number().int().min(0).max(6))
    .min(1, 'Choose at least one day.')
    .max(7)
    .transform((d) => [...new Set(d)].sort()),
  timeOfDay: hhmm,
  timeZone: z.string().trim().min(1).max(64).refine(isTimeZone, 'Choose a time zone.'),
  accountIds: z.array(z.uuid()).min(1, 'Choose at least one account.').max(20),
  topics: z.array(z.string().trim().min(3).max(1000)).min(1, 'Add at least one topic.').max(60),
  withImage: z.boolean().default(true),
});

export interface SocialPlanView {
  id: string;
  name: string;
  enabled: boolean;
  weekdays: number[];
  timeOfDay: string;
  timeZone: string;
  accountIds: string[];
  topics: string[];
  nextTopic: number;
  withImage: boolean;
  /** The next time a post from this plan goes out. */
  nextSlotAt: string | null;
}

/**
 * The next slot of a weekly plan strictly after `after`, as a UTC instant. Weekdays are those of
 * the plan's own time zone. Exported for the worker (drafting) and the settings screen.
 */
export function nextPlanSlot(
  plan: { weekdays: readonly number[]; timeOfDay: string; timeZone: string },
  after: Date,
): Date | null {
  if (!plan.weekdays.length) return null;
  const [hh, mm] = plan.timeOfDay.split(':').map(Number) as [number, number];
  // Walk day by day in the plan's zone (8 days covers a full week plus today).
  for (let i = 0; i <= 8; i++) {
    const probe = new Date(after.getTime() + i * 86_400_000);
    const parts = zonedParts(probe, plan.timeZone);
    const candidate = zonedToUtc(parts.year, parts.month, parts.day, hh, mm, plan.timeZone);
    const weekday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
    if (plan.weekdays.includes(weekday) && candidate.getTime() > after.getTime()) return candidate;
  }
  return null;
}

function zonedParts(d: Date, timeZone: string): { year: number; month: number; day: number } {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => Number(f.find((p) => p.type === t)?.value);
  return { year: get('year'), month: get('month'), day: get('day') };
}

/** Wall-clock time in a zone → UTC instant (two passes settle DST edges). */
function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): Date {
  let guess = Date.UTC(y, mo - 1, d, h, mi);
  for (let i = 0; i < 2; i++) {
    const f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(new Date(guess));
    const get = (t: string) => Number(f.find((p) => p.type === t)?.value);
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
    guess += Date.UTC(y, mo - 1, d, h, mi) - asUtc;
  }
  return new Date(guess);
}

/** AI use this month and in total (ADR 0061), from the CRM's own log of each call. */
export interface SocialAiUsageView {
  since: string;
  rows: {
    provider: string;
    model: string;
    kind: 'text' | 'image';
    calls: number;
    inputTokens: number;
    outputTokens: number;
    images: number;
    /** Estimated US dollars; null when the model's price is not known to the CRM. */
    costUsd: number | null;
  }[];
  totalUsd: number;
  /** Some calls used a model without a known price: the total is lower than the bill. */
  partial: boolean;
}

export const socialAiTestSchema = z.object({ what: z.enum(['text', 'image']).default('text') });
export interface SocialAiTestView {
  ok: boolean;
  provider: string;
  model: string;
  message: string;
  ms: number;
}
