import {
  aiImageSizeSchema,
  type ContentPostType,
  contentPostTypeSchema,
} from './social-formats.js';
import { z } from 'zod';
import { patchShape } from './patch.js';
import {
  type BufferBoard,
  bufferProviderOptionsSchema,
  type BufferProviderOptions,
} from './social-buffer.js';
import { isTimeZone } from './appointments.js';
import { recurrenceSchema, type RecurrenceRule } from './recurrence.js';
import {
  countryList,
  type GroupOptions,
  groupOptionsSchema,
  type GroupRunPreview,
  languageList,
  type SocialProtectionSettings,
} from './social-groups.js';
import { SOCIAL_PLATFORMS, type SocialPlatform } from './social.js';

/**
 * Social media library, scheduling and publishing (ADR 0051): reusable content with photos and
 * videos, publishing groups, one-off and recurring schedules, assisted manual publishing where a
 * platform offers no posting API, a calendar and a dashboard. Automatic publishing goes through
 * the existing approval and publishing pipeline (ADR 0047).
 */

// ───────────── Manual (assisted) destinations ─────────────

/**
 * Places the CRM cannot post to through an official API (or not yet, until the platform approves
 * the business): it prepares the caption and files, reminds people, and opens the destination.
 */
export const MANUAL_DESTINATION_KINDS = [
  'facebook_group',
  'linkedin_group',
  'linkedin_profile',
  'x_community',
  'tiktok',
  'pinterest',
  'snapchat',
  'youtube',
  'whatsapp_channel',
  'whatsapp_status',
  'telegram',
  'other',
] as const;
export type ManualDestinationKind = (typeof MANUAL_DESTINATION_KINDS)[number];

/** Why each kind is manual (checked 2026-12-13, docs/integrations/social-publishing.md). */
export const MANUAL_DESTINATION_INFO: Record<
  ManualDestinationKind,
  { label: string; reasonKey: string }
> = {
  facebook_group: { label: 'Facebook Group', reasonKey: 'facebookGroup' },
  linkedin_group: { label: 'LinkedIn Group', reasonKey: 'linkedinGroup' },
  linkedin_profile: { label: 'LinkedIn personal profile', reasonKey: 'linkedinProfile' },
  x_community: { label: 'X Community', reasonKey: 'xCommunity' },
  tiktok: { label: 'TikTok', reasonKey: 'tiktok' },
  pinterest: { label: 'Pinterest', reasonKey: 'pinterest' },
  snapchat: { label: 'Snapchat', reasonKey: 'snapchat' },
  youtube: { label: 'YouTube', reasonKey: 'youtube' },
  whatsapp_channel: { label: 'WhatsApp Channel', reasonKey: 'whatsappChannel' },
  whatsapp_status: { label: 'WhatsApp Status', reasonKey: 'whatsappStatus' },
  telegram: { label: 'Telegram', reasonKey: 'other' },
  other: { label: 'Other', reasonKey: 'other' },
};

const httpsUrl = z
  .url({ protocol: /^https$/, message: 'Use a full https:// link.' })
  .max(1000, 'Use a shorter link.');

export const manualDestinationInputSchema = z.object({
  kind: z.enum(MANUAL_DESTINATION_KINDS),
  name: z.string().trim().min(1).max(120),
  url: httpsUrl,
  brand: z.string().trim().max(80).nullable().default(null),
  notes: z.string().trim().max(1000).nullable().default(null),
  enabled: z.boolean().default(true),
});

export interface ManualDestinationView {
  id: string;
  kind: ManualDestinationKind;
  name: string;
  url: string;
  brand: string | null;
  notes: string | null;
  enabled: boolean;
  createdAt: string;
}

// ───────────── Publishing groups ─────────────

export const publishingGroupInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).nullable().default(null),
    accountIds: z.array(z.uuid()).max(100).default([]),
    destinationIds: z.array(z.uuid()).max(100).default([]),
  })
  .refine((g) => g.accountIds.length + g.destinationIds.length > 0, {
    message: 'Add at least one account or destination.',
    path: ['accountIds'],
  });

export interface PublishingGroupView {
  id: string;
  name: string;
  description: string | null;
  accountIds: string[];
  destinationIds: string[];
  createdAt: string;
}

// ───────────── Library ─────────────

export const SOCIAL_CONTENT_STATUSES = ['draft', 'ready', 'archived'] as const;
export type SocialContentStatus = (typeof SOCIAL_CONTENT_STATUSES)[number];

const optionalText = (max: number) => z.string().trim().max(max).nullable().default(null);

export const socialContentInputSchema = z.object({
  title: z.string().trim().min(1, 'Give the post a title.').max(200),
  caption: z.string().trim().max(5000).default(''),
  hashtags: z.string().trim().max(1000).default(''),
  linkUrl: httpsUrl.nullable().default(null),
  /** A wa.me link or other https link that opens a WhatsApp chat. */
  whatsappUrl: httpsUrl.nullable().default(null),
  brand: optionalText(80),
  departmentId: z.uuid().nullable().default(null),
  category: optionalText(80),
  campaign: optionalText(120),
  isTemplate: z.boolean().default(false),
  status: z.enum(['draft', 'ready']).default('draft'),
  /** Targeting used to match Facebook and LinkedIn groups (ADR 0054). */
  targetCountries: countryList,
  languages: languageList,
  audience: optionalText(300),
  products: optionalText(500),
  objective: optionalText(300),
  keywords: optionalText(500),
  /** The publication format (ADR 0062); `auto`: decided by the files, as before. */
  postType: contentPostTypeSchema.default('auto'),
  /** AI picture size asked for by hand, e.g. 1080x1920 (ADR 0062). */
  aiImageSize: aiImageSizeSchema.nullable().default(null),
});

export const socialContentPatchSchema = z
  .object(patchShape(socialContentInputSchema.shape))
  .extend({
    version: z.number().int().positive(),
    status: z.enum(SOCIAL_CONTENT_STATUSES).optional(),
    /** New order of the content's files (ids); files left out are kept at the end. */
    mediaOrder: z.array(z.uuid()).max(20).optional(),
  });

export const socialContentQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum([...SOCIAL_CONTENT_STATUSES, 'all']).default('all'),
  brand: z.string().trim().max(80).optional(),
  category: z.string().trim().max(80).optional(),
  campaign: z.string().trim().max(120).optional(),
  departmentId: z.uuid().optional(),
  templates: z.enum(['only', 'exclude', 'all']).default('all'),
});

/** Largest photo and video accepted in the library (bytes). */
export const LIBRARY_IMAGE_MAX_BYTES = 15 * 1024 * 1024;
export const LIBRARY_VIDEO_MAX_BYTES = 200 * 1024 * 1024;
export const LIBRARY_MAX_FILES = 10;

export interface SocialMediaFileView {
  id: string;
  kind: 'image' | 'video';
  name: string;
  mimeType: string;
  size: number;
  width: number | null;
  height: number | null;
  position: number;
  /** Platforms this file is for (ADR 0061); empty: every platform. */
  platforms: string[];
}

/** "Use this photo for": every platform (empty) or the ones chosen (ADR 0061). */
export const mediaPlatformsSchema = z.object({
  platforms: z.array(z.enum(SOCIAL_PLATFORMS)).max(SOCIAL_PLATFORMS.length).default([]),
});

export interface SocialContentView {
  id: string;
  title: string;
  caption: string;
  hashtags: string;
  linkUrl: string | null;
  whatsappUrl: string | null;
  brand: string | null;
  departmentId: string | null;
  departmentName: string | null;
  category: string | null;
  campaign: string | null;
  isTemplate: boolean;
  status: SocialContentStatus;
  targetCountries: string[];
  languages: string[];
  audience: string | null;
  products: string | null;
  objective: string | null;
  keywords: string | null;
  postType: ContentPostType;
  aiImageSize: string | null;
  media: SocialMediaFileView[];
  /** How many times it was published (each target that went out). */
  publishCount: number;
  lastPublishedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** The full text that goes out: caption, hashtags and links, in that order. */
export function composeCaption(c: {
  caption: string;
  hashtags: string;
  linkUrl: string | null;
  whatsappUrl: string | null;
}): string {
  return [c.caption.trim(), c.linkUrl ?? '', c.whatsappUrl ?? '', c.hashtags.trim()]
    .filter((p) => p.length > 0)
    .join('\n\n');
}

// ───────────── Schedules ─────────────

export const SCHEDULE_KINDS = ['now', 'once', 'recurring', 'manual', 'draft'] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

export const SCHEDULE_STATUSES = [
  'draft',
  'awaiting_approval',
  'active',
  'paused',
  'completed',
  'cancelled',
] as const;
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number];

export const DEFAULT_SOCIAL_TIME_ZONE = 'Asia/Dubai';

const timeZone = z.string().trim().min(1).max(64).refine(isTimeZone, 'Choose a time zone.');

export const socialScheduleInputSchema = z
  .object({
    contentId: z.uuid(),
    name: z.string().trim().max(120).nullable().default(null),
    /**
     * now: publish at once; once: at `startAt`; recurring: by `recurrence`; manual: reminders and
     * a prepared package only, at `startAt`; draft: saved without running.
     */
    kind: z.enum(SCHEDULE_KINDS),
    accountIds: z.array(z.uuid()).max(100).default([]),
    destinationIds: z.array(z.uuid()).max(2000).default([]),
    groupIds: z.array(z.uuid()).max(50).default([]),
    timeZone: timeZone.default(DEFAULT_SOCIAL_TIME_ZONE),
    startAt: z.iso.datetime({ offset: true }).nullable().default(null),
    recurrence: recurrenceSchema.nullable().default(null),
    /** Per account caption overrides (otherwise the content's caption). */
    captions: z
      .array(z.object({ accountId: z.uuid(), caption: z.string().max(5000) }))
      .max(100)
      .default([]),
    /** How Facebook and LinkedIn groups were chosen, and this campaign's limits (ADR 0054). */
    groupOptions: groupOptionsSchema.nullable().default(null),
    /**
     * Library auto-schedule (ADR 0056): more library posts to post in turn after `contentId`,
     * one per run. Only for recurring schedules.
     */
    rotationContentIds: z.array(z.uuid()).max(100).default([]),
    /** X accounts that publish through Buffer (ADR 0070): mode and thread. */
    providerOptions: bufferProviderOptionsSchema.nullable().default(null),
    /** The person saw the duplicate warning and wants to post it again anyway (ADR 0074). */
    allowDuplicate: z.boolean().default(false),
  })
  .superRefine((s, ctx) => {
    if (s.rotationContentIds.length && s.kind !== 'recurring')
      ctx.addIssue({
        code: 'custom',
        path: ['rotationContentIds'],
        message: 'Posting several library posts in turn needs a repeating schedule.',
      });
    if (s.rotationContentIds.includes(s.contentId))
      ctx.addIssue({
        code: 'custom',
        path: ['rotationContentIds'],
        message: 'The first post is already in the list.',
      });
    if (s.accountIds.length + s.destinationIds.length + s.groupIds.length === 0)
      ctx.addIssue({
        code: 'custom',
        path: ['accountIds'],
        message: 'Choose at least one account, destination or publishing group.',
      });
    if ((s.kind === 'once' || s.kind === 'manual') && !s.startAt)
      ctx.addIssue({ code: 'custom', path: ['startAt'], message: 'Choose the date and time.' });
    if (s.kind === 'recurring' && !s.recurrence)
      ctx.addIssue({ code: 'custom', path: ['recurrence'], message: 'Set how often it repeats.' });
  });
export type SocialScheduleInput = z.input<typeof socialScheduleInputSchema>;

export const socialSchedulePatchSchema = z.object({
  version: z.number().int().positive(),
  /** pause, resume, cancel (stops all future runs) or approve. */
  action: z.enum(['pause', 'resume', 'cancel', 'approve']).optional(),
  name: z.string().trim().max(120).nullable().optional(),
  accountIds: z.array(z.uuid()).max(100).optional(),
  destinationIds: z.array(z.uuid()).max(2000).optional(),
  groupIds: z.array(z.uuid()).max(50).optional(),
  groupOptions: groupOptionsSchema.nullable().optional(),
  rotationContentIds: z.array(z.uuid()).max(100).optional(),
  providerOptions: bufferProviderOptionsSchema.nullable().optional(),
  allowDuplicate: z.boolean().optional(),
  timeZone: timeZone.optional(),
  startAt: z.iso.datetime({ offset: true }).nullable().optional(),
  recurrence: recurrenceSchema.nullable().optional(),
});

export interface SocialScheduleView {
  id: string;
  contentId: string;
  contentTitle: string;
  name: string | null;
  kind: ScheduleKind;
  status: ScheduleStatus;
  accountIds: string[];
  destinationIds: string[];
  groupIds: string[];
  groupOptions: GroupOptions | null;
  /** Library posts posted in turn after the first (ADR 0056), with their titles. */
  rotation: { id: string; title: string }[];
  /** X through Buffer (ADR 0070). */
  providerOptions: BufferProviderOptions | null;
  timeZone: string;
  startAt: string | null;
  /** The time asked for, when the CRM moved the post to the next free one (ADR 0074). */
  shiftedFrom: string | null;
  recurrence: RecurrenceRule | null;
  runCount: number;
  nextRunAt: string | null;
  lastRunAt: string | null;
  /** Why the latest run could not be prepared (ADR 0061), until a run succeeds. */
  lastError: string | null;
  /** The next few runs (for the screen), in UTC. */
  upcoming: string[];
  createdBy: string | null;
  approvedBy: string | null;
  createdAt: string;
  version: number;
}

/** The same post on the same account within the duplicate window (ADR 0074). */
export interface SocialDuplicate {
  accountId: string;
  accountName: string;
  platform: SocialPlatform;
  title: string;
  at: string;
  /** published, or waiting to go out. */
  state: 'published' | 'waiting';
}

/** `POST /social/library/schedules/preview`: what would happen, before anything is saved. */
export interface SocialSchedulePreview {
  automatic: { accountId: string; platform: string }[];
  manual: { name: string; reason: string }[];
  groups: GroupRunPreview;
  duplicates: SocialDuplicate[];
  /** The time is taken on one of the accounts: the next free time the post will move to. */
  shift: { from: string; to: string; gapMinutes: number; accountName: string } | null;
  /** X captions over 280 characters: scheduling is refused until they are shorter. */
  tooLong: { accountId: string; accountName: string; length: number; message: string }[];
}

// ───────────── Manual publishing tasks ─────────────

/** rejected: the group's moderators declined it; held: publishing there is paused (ADR 0054). */
/** moderation: posted, waiting for the group's moderators to approve it (ADR 0061). */
export const MANUAL_TASK_STATUSES = [
  'pending',
  'done',
  'moderation',
  'skipped',
  'rejected',
  'held',
] as const;
export type ManualTaskStatus = (typeof MANUAL_TASK_STATUSES)[number];

export const manualTaskPatchSchema = z.object({
  status: z.enum(['done', 'moderation', 'skipped', 'pending', 'rejected']),
  postedUrl: httpsUrl.nullable().default(null),
  note: z.string().trim().max(500).nullable().default(null),
  /**
   * The platform warned or restricted the account used to post (group tasks): publishing to that
   * platform's groups pauses until an administrator resumes it.
   */
  problem: z.enum(['warning', 'restriction']).nullable().default(null),
});

/** Move a waiting by-hand task to another time (ADR 0058). */
export const manualTaskRescheduleSchema = z.object({
  dueAt: z.iso.datetime({ offset: true }),
});

export interface ManualTaskView {
  id: string;
  postId: string;
  contentId: string | null;
  contentTitle: string | null;
  destinationId: string | null;
  kind: string;
  destinationName: string;
  destinationUrl: string | null;
  /** Why it is manual (no API, video not supported by the API, approval pending…). */
  reason: string;
  caption: string;
  media: SocialMediaFileView[];
  dueAt: string;
  status: ManualTaskStatus;
  /** Group tasks: relevance when chosen and the reference code in the post's links. */
  score: number | null;
  refCode: string | null;
  problem: string | null;
  /** The posting account for a group task (ADR 0058). */
  identityId: string | null;
  identityName: string | null;
  doneBy: string | null;
  doneAt: string | null;
  postedUrl: string | null;
  note: string | null;
}

// ───────────── Calendar and history ─────────────

export const socialCalendarQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
    platform: z.string().trim().max(40).optional(),
    brand: z.string().trim().max(80).optional(),
    campaign: z.string().trim().max(120).optional(),
  })
  .refine((q) => new Date(q.to).getTime() - new Date(q.from).getTime() <= 62 * 86_400_000, {
    message: 'Show at most two months at once.',
    path: ['to'],
  });

export type CalendarEventKind =
  | 'scheduled'
  | 'awaiting_approval'
  | 'recurring'
  | 'published'
  | 'partly_published'
  | 'failed'
  | 'manual';

export interface SocialCalendarEvent {
  /** post:<id>, run:<scheduleId>:<iso>, task:<id>. */
  key: string;
  kind: CalendarEventKind;
  at: string;
  title: string;
  platforms: string[];
  postId: string | null;
  scheduleId: string | null;
  taskId: string | null;
  contentId: string | null;
  brand: string | null;
  campaign: string | null;
  /** Can be dragged to another time (a single post that has not gone out yet). */
  movable: boolean;
  /** The post's version, sent back when it is moved. */
  version: number | null;
}

export const calendarMoveSchema = z.object({
  postId: z.uuid(),
  version: z.number().int().positive(),
  scheduledFor: z.iso.datetime({ offset: true }),
});

export const socialHistoryQuerySchema = z.object({
  contentId: z.uuid().optional(),
  status: z.enum(['published', 'failed', 'all']).default('all'),
  platform: z.string().trim().max(40).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export interface SocialHistoryRow {
  targetId: string;
  postId: string;
  contentId: string | null;
  contentTitle: string | null;
  scheduleId: string | null;
  accountName: string;
  platform: SocialPlatform;
  status: 'pending' | 'published' | 'failed' | 'skipped';
  scheduledFor: string;
  publishedAt: string | null;
  url: string | null;
  error: string | null;
  attempts: number;
  /** The platform's id for the published post. */
  externalId: string | null;
  /** X through Buffer (ADR 0070): where the post is in the CRM's Buffer queue. */
  buffer: { status: string; note: string | null } | null;
}

// ───────────── Publishing rules (compliance) ─────────────

export const socialPublishingSettingsSchema = z.object({
  /** At least this many minutes between two posts on one account. */
  minIntervalMinutes: z.number().int().min(0).max(10_080).default(60),
  /** At most this many posts per account per day (Dubai day by default). */
  maxPostsPerDay: z.number().int().min(1).max(100).default(10),
  /** The same content is not posted to the same account again within this many hours. */
  duplicateWindowHours: z.number().int().min(0).max(8760).default(24),
  /** Runs missed while the server was down are made up if not older than this (minutes). */
  catchUpMinutes: z.number().int().min(0).max(1440).default(60),
  /** Posts from people without approval rights wait for an approver. */
  requireApproval: z.boolean().default(true),
  timeZone: timeZone.default(DEFAULT_SOCIAL_TIME_ZONE),
});
export type SocialPublishingSettings = z.output<typeof socialPublishingSettingsSchema>;
export const SOCIAL_PUBLISHING_DEFAULTS: SocialPublishingSettings =
  socialPublishingSettingsSchema.parse({});
export const SOCIAL_PUBLISHING_SETTINGS_KEY = 'social.publishing';

// ───────────── Dashboard ─────────────

export interface SocialSignInWarning {
  accountId: string;
  accountName: string;
  platform: SocialPlatform;
  expiresAt: string | null;
  state: 'expired' | 'expiring';
}

export interface SocialDashboardView {
  library: { total: number; templates: number; archived: number };
  posts: {
    scheduled: number;
    awaitingApproval: number;
    published: number;
    failed: number;
    /** Published targets ÷ finished targets in the last 30 days, 0–100, or null. */
    successRate: number | null;
  };
  activeRecurring: number;
  pausedRecurring: number;
  manualPending: number;
  accounts: { connected: number; expiringSoon: number; withErrors: number; manual: number };
  /** Sign-ins that ended or are about to (ADR 0074), soonest first. */
  signIns: SocialSignInWarning[];
  upcoming: SocialCalendarEvent[];
  recentFailures: SocialHistoryRow[];
  byPlatform: { platform: string; published: number; failed: number }[];
  /** Engagement is not read from the platforms yet; null says so on the screen. */
  engagement: null;
}

export interface SocialLibraryOptions {
  /** `publish`: the CRM publishes there by itself (YouTube: videos only, ADR 0068). */
  accounts: {
    id: string;
    name: string;
    platform: SocialPlatform;
    publish: boolean;
    /** `buffer` when the account publishes through Buffer (X, TikTok, Pinterest; ADR 0070, 0071). */
    via: 'direct' | 'buffer';
    /** Pinterest: the account's boards and the one Pins go to by default; empty elsewhere. */
    boards: BufferBoard[];
    defaultBoardId: string | null;
  }[];
  destinations: ManualDestinationView[];
  groups: PublishingGroupView[];
  departments: { id: string; name: string }[];
  brands: string[];
  categories: string[];
  campaigns: string[];
  settings: SocialPublishingSettings;
  /** Group limits and account protection (ADR 0054). */
  protection: SocialProtectionSettings;
  /** Facebook and LinkedIn groups in the library that can be chosen (enabled, not blacklisted). */
  groupCount: { facebook_group: number; linkedin_group: number };
  can: { create: boolean; approve: boolean; manage: boolean };
}

/** `POST /social/library/ai-write`: the AI writes or improves a library post (ADR 0056). */
export const socialAiWriteSchema = z.object({
  brief: z.string().trim().min(3, 'Say what the post is about.').max(2000),
  caption: z.string().trim().max(5000).default(''),
  hashtags: z.string().trim().max(1000).default(''),
});

export interface SocialAiWriteView {
  title: string;
  caption: string;
  hashtags: string;
}

// ───────────── Simplified publishing (ADR 0061) ─────────────

/** The five statuses Publishing History shows. */
export const RESULT_STATUSES = [
  'scheduled',
  'published',
  'failed',
  'manual_action',
  'moderation',
] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number];

export const socialResultsQuerySchema = z.object({
  status: z.enum([...RESULT_STATUSES, 'all']).default('all'),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

/** One publication: a post on one account, or one manual destination or group, for one date. */
export interface SocialResultRow {
  /** `t:<target id>` for automatic publications, `m:<task id>` for manual ones. */
  id: string;
  kind: 'automatic' | 'manual';
  postId: string;
  contentId: string | null;
  title: string;
  /** facebook, instagram…, or facebook_group, linkedin_group, tiktok… */
  platform: string;
  destination: string;
  destinationUrl: string | null;
  /** The format published (ADR 0062): photo, reel, story…; null when not recorded (older posts). */
  postType: string | null;
  scheduledAt: string;
  publishedAt: string | null;
  status: ResultStatus;
  url: string | null;
  error: string | null;
  /** Automatic and waiting: not before this time (moved, spaced out or tried again; ADR 0074). */
  waitsUntil: string | null;
  /** A Retry button: failed automatic publications. */
  canRetry: boolean;
  /** Manual: the caption to copy and the files to download. */
  caption: string | null;
  media: SocialMediaFileView[];
  /** X through Buffer (ADR 0070): where the post stands in the Buffer queue. */
  buffer: { status: string; note: string | null } | null;
}

export const socialAiPostSchema = z.object({
  instruction: z.string().trim().min(5, 'Say what the post is about.').max(2000),
  /** Draw an advertising picture as well (AI photos must be on). */
  withImage: z.boolean().default(true),
  /** Regenerate into this draft instead of making a new one. */
  contentId: z.uuid().nullable().default(null),
  /** What to make again: everything, only the text, or only the picture. */
  part: z.enum(['all', 'text', 'image']).default('all'),
  brand: z.string().trim().max(80).nullable().default(null),
  /** The format the post is for; the picture is drawn in its shape (ADR 0062). */
  postType: contentPostTypeSchema.default('auto'),
  /** A picture size asked for by hand, e.g. 1080x1920; otherwise the format's size. */
  imageSize: aiImageSizeSchema.nullable().default(null),
});

export interface SocialAiPostView {
  content: SocialContentView;
  /** Why the picture was not made (AI photos off, quota…), shown next to the draft. */
  imageNote: string | null;
}
