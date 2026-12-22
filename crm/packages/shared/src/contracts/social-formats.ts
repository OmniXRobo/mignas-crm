import { z } from 'zod';
import type { SocialPlatform } from './social.js';

/**
 * Publication formats per platform (ADR 0062, docs/integrations/social-publishing.md, checked
 * against the platforms' official documentation on 2026-12-16).
 *
 * - `auto`: the CRM publishes it through the platform's official API.
 * - `assisted`: the platform offers the format, but not through an API the business can use yet
 *   (no API, or an app approval the business does not have): the CRM prepares the caption and
 *   files and reminds a person, who posts it and records the link.
 * - missing: the platform does not offer the format; it is not shown.
 */

export const POST_TYPES = [
  'text',
  'photo',
  'multi_photo',
  'carousel',
  'video',
  'reel',
  'story',
  'short',
  'document',
  'pin',
] as const;
export type PostType = (typeof POST_TYPES)[number];

/** English names, for reasons stored with manual tasks (the screens use their own words). */
export const POST_TYPE_LABEL: Record<PostType, string> = {
  text: 'text posts',
  photo: 'photo posts',
  multi_photo: 'multiple-photo posts',
  carousel: 'carousels',
  video: 'video posts',
  reel: 'Reels',
  story: 'Stories',
  short: 'Shorts',
  document: 'document posts',
  pin: 'Pins',
};

/** Stored on content: a format, or `auto` (decided by the files, as before ADR 0062). */
export const CONTENT_POST_TYPES = ['auto', ...POST_TYPES] as const;
export type ContentPostType = (typeof CONTENT_POST_TYPES)[number];
export const contentPostTypeSchema = z.enum(CONTENT_POST_TYPES);

export type FormatSupport = 'auto' | 'assisted';

/** Where a format can go. */
export type FormatTarget = SocialPlatform;

export interface PostTypeRule {
  /** What the post needs. */
  media: 'none' | 'photo' | 'photos' | 'video' | 'photo_or_video' | 'document';
  /** Fewest and most photos (multi-photo posts and carousels). */
  minPhotos?: number;
  maxPhotos?: number;
}

export const POST_TYPE_RULES: Record<PostType, PostTypeRule> = {
  text: { media: 'none' },
  photo: { media: 'photo', minPhotos: 1, maxPhotos: 1 },
  multi_photo: { media: 'photos', minPhotos: 2, maxPhotos: 10 },
  carousel: { media: 'photos', minPhotos: 2, maxPhotos: 10 },
  video: { media: 'video' },
  reel: { media: 'video' },
  story: { media: 'photo_or_video' },
  short: { media: 'video' },
  document: { media: 'document' },
  pin: { media: 'photo_or_video' },
};

export interface FormatSpec {
  support: FormatSupport;
  /** Recommended size in pixels for this format on this platform. */
  width: number;
  height: number;
  /** Most photos the platform takes in one post of this format. */
  maxPhotos?: number;
  /** Longest video, in seconds, where the platform sets one. */
  maxSeconds?: number;
  /** Shown next to the format: why a person posts it, or a limit worth knowing. */
  note?: string;
}

const PORTRAIT = { width: 1080, height: 1350 };
const VERTICAL = { width: 1080, height: 1920 };
const SQUARE = { width: 1080, height: 1080 };
const LANDSCAPE = { width: 1920, height: 1080 };

const APPROVAL = 'Needs the platform to approve the business’s app; until then a person posts it.';

/**
 * What each platform offers. Facebook: Pages API feed, photos (several unpublished photos joined
 * with `attached_media`), Video API, Reels Publishing API (`/video_reels`), Page Stories API
 * (`/photo_stories`, `/video_stories`). Instagram: Content Publishing (`image_url`, `CAROUSEL`
 * with up to 10 children, `REELS`, `STORIES`). LinkedIn: Posts API with Images API and
 * MultiImage (2 to 20 images); videos and documents need their own upload APIs, prepared for a
 * person for now. X: `POST /2/tweets` with up to 4 photos; videos prepared for a person.
 * YouTube: videos and Shorts uploaded with `videos.insert` (ADR 0068). TikTok and Pinterest:
 * published through Buffer (`BUFFER_FORMATS`, ADR 0071); their own APIs, and Snapchat's, need app
 * approvals the business does not have.
 */
export const PLATFORM_FORMATS: Record<FormatTarget, Partial<Record<PostType, FormatSpec>>> = {
  facebook: {
    text: { support: 'auto', width: 0, height: 0 },
    photo: { support: 'auto', ...PORTRAIT },
    multi_photo: { support: 'auto', ...SQUARE, maxPhotos: 10 },
    video: { support: 'auto', ...PORTRAIT },
    reel: { support: 'auto', ...VERTICAL, maxSeconds: 90 },
    story: { support: 'auto', ...VERTICAL, maxSeconds: 60 },
  },
  instagram: {
    photo: { support: 'auto', ...PORTRAIT },
    carousel: { support: 'auto', ...PORTRAIT, maxPhotos: 10 },
    reel: { support: 'auto', ...VERTICAL, maxSeconds: 900 },
    story: { support: 'auto', ...VERTICAL, maxSeconds: 60 },
  },
  linkedin: {
    text: { support: 'auto', width: 0, height: 0 },
    photo: { support: 'auto', width: 1200, height: 1200 },
    multi_photo: { support: 'auto', width: 1200, height: 1200, maxPhotos: 20 },
    video: {
      support: 'assisted',
      ...LANDSCAPE,
      note: 'LinkedIn videos need its separate video upload; a person posts them for now.',
    },
    document: {
      support: 'assisted',
      width: 1080,
      height: 1350,
      note: 'PDF or PowerPoint carousel; a person uploads it on LinkedIn.',
    },
  },
  x: {
    text: { support: 'auto', width: 0, height: 0 },
    photo: { support: 'auto', width: 1600, height: 900 },
    multi_photo: { support: 'auto', width: 1200, height: 1200, maxPhotos: 4 },
    video: {
      support: 'assisted',
      width: 1280,
      height: 720,
      maxSeconds: 140,
      note: 'X videos need its chunked media upload; a person posts them for now.',
    },
  },
  youtube: {
    video: { support: 'auto', ...LANDSCAPE },
    short: { support: 'auto', ...VERTICAL, maxSeconds: 180 },
  },
  tiktok: {
    photo: { support: 'assisted', ...VERTICAL, note: APPROVAL },
    multi_photo: { support: 'assisted', ...VERTICAL, maxPhotos: 35, note: APPROVAL },
    video: { support: 'assisted', ...VERTICAL, maxSeconds: 600, note: APPROVAL },
  },
  pinterest: {
    pin: { support: 'assisted', width: 1000, height: 1500, note: APPROVAL },
    video: { support: 'assisted', ...VERTICAL, note: APPROVAL },
  },
  snapchat: {
    story: { support: 'assisted', ...VERTICAL, maxSeconds: 60, note: APPROVAL },
    video: {
      support: 'assisted',
      ...VERTICAL,
      maxSeconds: 60,
      note: 'Spotlight; no public API for organic posts.',
    },
  },
};

/**
 * TikTok and Pinterest through Buffer (ADR 0071). Buffer takes up to 10 TikTok photos or one video
 * of 3 seconds to 10 minutes, and one picture or one video (up to 15 minutes) for a Pin.
 */
const BUFFER_FORMATS: Partial<Record<FormatTarget, Partial<Record<PostType, FormatSpec>>>> = {
  tiktok: {
    photo: { support: 'auto', ...VERTICAL },
    multi_photo: { support: 'auto', ...VERTICAL, maxPhotos: 10 },
    video: { support: 'auto', ...VERTICAL, maxSeconds: 600 },
  },
  pinterest: {
    pin: { support: 'auto', width: 1000, height: 1500, maxPhotos: 1 },
    video: { support: 'auto', ...VERTICAL, maxSeconds: 900 },
  },
};

/** Video formats that stand in for each other where a platform lacks the one chosen. */
const VIDEO_ALIASES: Partial<Record<PostType, PostType[]>> = {
  video: ['reel', 'short'],
  reel: ['short', 'video'],
  short: ['reel', 'video'],
};

/**
 * X through Buffer (ADR 0070): Buffer uploads videos itself, so X videos are published
 * automatically there instead of being prepared for a person.
 */
const X_BUFFER_VIDEO: FormatSpec = { support: 'auto', width: 1280, height: 720, maxSeconds: 140 };

/**
 * How a platform takes this format, or null when it does not offer it. `via` is how the account
 * publishes (X, TikTok and Pinterest accounts can publish through Buffer).
 */
export function formatSpec(
  target: FormatTarget,
  type: PostType,
  via: 'direct' | 'buffer' = 'direct',
): FormatSpec | null {
  if (via === 'buffer' && target === 'x' && type === 'video') return X_BUFFER_VIDEO;
  if (via === 'buffer' && BUFFER_FORMATS[target]) return BUFFER_FORMATS[target][type] ?? null;
  return PLATFORM_FORMATS[target][type] ?? null;
}

/** Formats offered by at least one of these platforms (what the Create Post screen shows). */
export function formatsFor(targets: readonly FormatTarget[]): PostType[] {
  return POST_TYPES.filter((t) => targets.some((p) => formatSpec(p, t)));
}

/**
 * The format a post goes out in on one platform. `auto` keeps the behaviour from before formats:
 * a video goes out as the platform's video (an Instagram Reel), else a photo, else text.
 */
export function resolvePostType(
  type: ContentPostType,
  target: FormatTarget,
  media: { photos: number; videos: number },
): PostType {
  if (type !== 'auto') {
    if (formatSpec(target, type)) return type;
    // A picture on Pinterest is a Pin.
    if (target === 'pinterest' && type === 'photo') return 'pin';
    // Platforms name their video formats differently: a video post goes to Instagram as a Reel,
    // a Reel goes to YouTube as a Short, and so on.
    return VIDEO_ALIASES[type]?.find((t) => formatSpec(target, t)) ?? type;
  }
  if (media.videos) return target === 'instagram' ? 'reel' : 'video';
  if (media.photos && target === 'pinterest') return 'pin';
  if (media.photos > 1 && formatSpec(target, 'multi_photo')) return 'multi_photo';
  if (media.photos > 1 && formatSpec(target, 'carousel')) return 'carousel';
  if (media.photos) return 'photo';
  return 'text';
}

/** Why the files do not fit the format, or null when they do. */
export function mediaProblem(
  type: PostType,
  media: { photos: number; videos: number; documents?: number },
  maxPhotos?: number,
): string | null {
  const rule = POST_TYPE_RULES[type];
  switch (rule.media) {
    case 'none':
      return null;
    case 'photo':
      return media.photos ? null : 'Add a photo.';
    case 'photos': {
      const max = Math.min(maxPhotos ?? rule.maxPhotos ?? 10, rule.maxPhotos ?? 10);
      if (media.photos < (rule.minPhotos ?? 2)) return 'Add at least two photos.';
      if (media.photos > max) return `Use at most ${String(max)} photos here.`;
      return null;
    }
    case 'video':
      return media.videos ? null : 'Add a video.';
    case 'photo_or_video':
      return media.photos || media.videos ? null : 'Add a photo or a video.';
    case 'document':
      return media.documents ? null : 'Add the PDF or PowerPoint file (posted by hand).';
  }
}

/** AI picture sizes a person can ask for (ADR 0062): width × height, 256 to 4096 pixels. */
export const aiImageSizeSchema = z
  .string()
  .trim()
  .regex(/^\d{3,4}x\d{3,4}$/, 'Write the size as width x height, e.g. 1080x1920.')
  .refine(
    (s) => {
      const [w, h] = s.split('x').map(Number);
      return Boolean(w && h && w >= 256 && h >= 256 && w <= 4096 && h <= 4096);
    },
    { message: 'Use 256 to 4096 pixels on each side.' },
  );

export function parseImageSize(
  s: string | null | undefined,
): { width: number; height: number } | null {
  if (!s || !aiImageSizeSchema.safeParse(s).success) return null;
  const [width, height] = s.split('x').map(Number) as [number, number];
  return { width, height };
}
