import { appendAudit, type Prisma } from '@flydesk/db';
import {
  bufferCaption,
  composeCaption,
  isBufferPlatform,
  CONTENT_POST_TYPES,
  type ContentPostType,
  formatSpec,
  MANUAL_DESTINATION_INFO,
  mediaProblem,
  POST_TYPE_LABEL,
  type PostType,
  resolvePostType,
  nextOccurrence,
  recurrenceSchema,
  SOCIAL_PLATFORM_INFO,
  SOCIAL_PUBLISHING_DEFAULTS,
  SOCIAL_PUBLISHING_SETTINGS_KEY,
  type SocialPlatform,
  type SocialPublishingSettings,
  xCaptionProblem,
  bufferProviderOptionsSchema,
  socialPublishingSettingsSchema,
  zonedParts,
  zonedTimeToUtc,
} from '@flydesk/shared';
import { adapterFor } from './adapters/index.js';
import { cutImage } from './ai.js';
import {
  type ContentRow,
  existingGroupTimes,
  groupCaption,
  type GroupRow,
  loadProtectionSettings,
  lockGroupPlanning,
  openHolds,
  paceGroups,
  parseGroupOptions,
  type RankedGroup,
  rankGroups,
  selectForRun,
  uniqueRef,
} from './group-engine.js';
import { PAUSED_PREFIX } from './pauses.js';
import { nextFreeSlot, postFingerprint, takenByPosts } from './slots.js';
import type { SocialDeps } from './types.js';

type Tx = Prisma.TransactionClient;
type Db = Tx | SocialDeps['prisma'];

/**
 * The social media library's publishing engine (ADR 0051). Schedules are stored in the database
 * with their next run; the worker turns each due run into one post (unique per schedule and run,
 * so a restart or a second worker never posts twice) and the existing publishing sweep sends it.
 * Destinations without a posting API become manual tasks with the caption and files ready.
 */

export async function loadPublishingSettings(
  db: Db,
  organizationId: string,
): Promise<SocialPublishingSettings> {
  const row = await db.appSetting.findUnique({
    where: { organizationId_key: { organizationId, key: SOCIAL_PUBLISHING_SETTINGS_KEY } },
  });
  const parsed = socialPublishingSettingsSchema.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : SOCIAL_PUBLISHING_DEFAULTS;
}

/** Storage key of a library photo cut to one platform size. */
export function libraryCutKey(
  organizationId: string,
  fileId: string,
  width: number,
  height: number,
): string {
  return `social/${organizationId}/library/${fileId}-${String(width)}x${String(height)}.jpg`;
}

interface FileRow {
  id: string;
  organizationId: string;
  kind: string;
  storageKey: string;
  sha256?: string;
  cuts: unknown;
  /** Platforms this file is for; empty or missing: every platform (ADR 0061). */
  platforms?: string[];
}

/**
 * The file of this kind a platform gets (ADR 0061): one chosen for that platform first, otherwise
 * the first one meant for every platform. Files chosen for other platforms only are never used.
 */
export function fileForPlatform<T extends FileRow>(
  media: T[],
  kind: 'image' | 'video',
  platform: string,
): T | null {
  const ofKind = media.filter((m) => m.kind === kind);
  return (
    ofKind.find((m) => m.platforms?.includes(platform)) ??
    ofKind.find((m) => !m.platforms?.length) ??
    null
  );
}

/**
 * Every file of this kind a platform gets, in order (ADR 0062, multi-photo posts and carousels):
 * the ones chosen for that platform when there are any, otherwise the ones for every platform.
 */
export function filesForPlatform<T extends FileRow>(
  media: T[],
  kind: 'image' | 'video',
  platform: string,
): T[] {
  const ofKind = media.filter((m) => m.kind === kind);
  const own = ofKind.filter((m) => m.platforms?.includes(platform));
  return own.length ? own : ofKind.filter((m) => !m.platforms?.length);
}

/**
 * The photo cut to each size these platforms need, made once and kept on the file, so content
 * published again is not cut or uploaded again.
 */
export async function ensureCuts(
  deps: Pick<SocialDeps, 'prisma' | 'store'>,
  file: FileRow,
  platforms: SocialPlatform[],
): Promise<Record<string, string>> {
  return ensureCutSizes(
    deps,
    file,
    platforms.map((p) => SOCIAL_PLATFORM_INFO[p].image),
  );
}

/** The photo fitted to each of these sizes (ADR 0062), made once and kept on the file. */
export async function ensureCutSizes(
  deps: Pick<SocialDeps, 'prisma' | 'store'>,
  file: FileRow,
  wanted: { width: number; height: number }[],
): Promise<Record<string, string>> {
  const cuts = { ...((file.cuts ?? {}) as Record<string, string>) };
  if (file.kind !== 'image') return cuts;
  const sizes = new Map<string, { width: number; height: number }>();
  for (const { width, height } of wanted) {
    if (width > 0 && height > 0) sizes.set(`${String(width)}x${String(height)}`, { width, height });
  }
  const missing = [...sizes].filter(([k]) => !cuts[k]);
  if (!missing.length) return cuts;
  if (!deps.store) throw new Error('File storage (S3_*) is not configured on the server.');
  const original = await deps.store.bytes(file.storageKey);
  for (const [k, { width, height }] of missing) {
    const key = libraryCutKey(file.organizationId, file.id, width, height);
    await deps.store.put(key, await cutImage(original, width, height), 'image/jpeg');
    cuts[k] = key;
  }
  await deps.prisma.socialMediaFile.update({ where: { id: file.id }, data: { cuts } });
  return cuts;
}

/** Start and end of the local day that contains `at`. */
function localDay(at: Date, timeZone: string): { start: Date; end: Date } {
  const p = zonedParts(at, timeZone);
  const start = zonedTimeToUtc(p.year, p.month, p.day, 0, 0, timeZone);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day) + 86_400_000);
  const end = zonedTimeToUtc(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    0,
    0,
    timeZone,
  );
  return { start, end };
}

/**
 * Why this account may not get the post at `slot` under the business's posting rules, or null:
 * the daily limit, and repeats of the same content (the same library item, or the same text with
 * the same files). A time that is taken is not a reason: the post moves (`freeSlotFor`).
 */
export async function complianceBlock(
  db: Db,
  input: {
    organizationId: string;
    accountId: string;
    contentId: string;
    fingerprint?: string | null;
    slot: Date;
    settings: SocialPublishingSettings;
    /** The run's schedule: its own earlier runs are wanted repeats, not duplicates (ADR 0061). */
    scheduleId?: string | null;
    /** A post tried again is not its own neighbour. */
    excludePostId?: string | null;
    /** A person saw the duplicate warning and chose to post anyway (ADR 0074). */
    allowDuplicate?: boolean;
  },
): Promise<string | null> {
  const { accountId, contentId, slot, settings } = input;
  const day = localDay(slot, settings.timeZone);
  const ids = [accountId];
  const today = await takenByPosts(
    db,
    input.organizationId,
    ids,
    new Date(day.start.getTime() - 1),
    day.end,
    { postId: input.excludePostId ?? null },
  );
  if (today.length >= settings.maxPostsPerDay)
    return `This account already has ${String(settings.maxPostsPerDay)} posts that day (posting rules). Change "Most posts per day" under Connected accounts → Publishing rules.`;
  if (settings.duplicateWindowHours > 0 && !input.allowDuplicate) {
    const window = settings.duplicateWindowHours * 3_600_000;
    const near = await takenByPosts(
      db,
      input.organizationId,
      ids,
      new Date(slot.getTime() - window),
      new Date(slot.getTime() + window),
      { postId: input.excludePostId ?? null, scheduleId: input.scheduleId ?? null },
    );
    if (
      near.some(
        (t) =>
          t.contentId === contentId ||
          (t.fingerprint !== null && t.fingerprint === (input.fingerprint ?? '')),
      )
    )
      return `The same content goes to this account within ${String(settings.duplicateWindowHours)} hours (duplicate prevention).`;
  }
  return null;
}

/**
 * The time this account can take a post at or after `slot`, keeping the business's gap between
 * posts (ADR 0074). Without a gap set, the post keeps its time.
 */
export async function freeSlotFor(
  db: Db,
  input: {
    organizationId: string;
    accountId: string;
    slot: Date;
    settings: SocialPublishingSettings;
    excludePostId?: string | null;
  },
): Promise<Date> {
  const gap = input.settings.minIntervalMinutes * 60_000;
  if (gap <= 0) return input.slot;
  const taken = await takenByPosts(
    db,
    input.organizationId,
    [input.accountId],
    new Date(input.slot.getTime() - gap),
    new Date(input.slot.getTime() + 14 * 86_400_000),
    { postId: input.excludePostId ?? null },
  );
  const at = nextFreeSlot(
    input.slot.getTime(),
    taken.map((t) => t.at.getTime()),
    gap,
  );
  return at === null ? input.slot : new Date(at);
}

/** Accounts and manual destinations a schedule reaches, with its publishing groups expanded. */
export async function resolveDestinations(
  db: Db,
  organizationId: string,
  s: { accountIds: string[]; destinationIds: string[]; groupIds: string[] },
): Promise<{ accountIds: string[]; destinationIds: string[] }> {
  const groups = s.groupIds.length
    ? await db.socialPublishingGroup.findMany({
        where: { id: { in: s.groupIds }, organizationId, deletedAt: null },
      })
    : [];
  return {
    accountIds: [...new Set([...s.accountIds, ...groups.flatMap((g) => g.accountIds)])],
    destinationIds: [...new Set([...s.destinationIds, ...groups.flatMap((g) => g.destinationIds)])],
  };
}

export interface RunPlan {
  /** Automatic targets: account, platform, caption, photo key per size or video key. */
  targets: {
    accountId: string;
    platform: SocialPlatform;
    caption: string;
    imageKey: string | null;
    width: number | null;
    height: number | null;
    videoKey: string | null;
    /** The format on this account (ADR 0062). */
    postType: PostType;
    /** Second and later photos (multi-photo posts and carousels), cut to the same size. */
    extraImageKeys: string[];
    /** The same text and files give the same value (ADR 0074). */
    fingerprint: string;
  }[];
  /** X captions over the limit: a schedule with one is refused (ADR 0074). */
  tooLong: { accountId: string; name: string; caption: string; message: string }[];
  manual: {
    destinationId: string | null;
    kind: string;
    name: string;
    url: string | null;
    reason: string;
    caption: string;
  }[];
  /** Facebook and LinkedIn groups chosen for the run (ADR 0054): checked and paced per run. */
  groups: GroupRow[];
}

/** A run's groups after revalidation, before they get times (outside the transaction). */
export interface PreparedGroups {
  keep: RankedGroup[];
  dropped: { group: RankedGroup; reason: string }[];
  options: ReturnType<typeof parseGroupOptions>;
  limits: Awaited<ReturnType<typeof loadProtectionSettings>>['groupLimits'];
  /** "Enforce Daily Group Posting Limit" (ADR 0058). */
  enforceDailyLimit: boolean;
  aiNote: string | null;
}

/**
 * Revalidates a run's groups now (ADR 0054): relevance, the group's rules and permission, holds,
 * frequency and repeats, with the AI scores reused while neither content nor group changed.
 */
export async function prepareGroups(
  deps: Pick<SocialDeps, 'prisma' | 'store' | 'keyring' | 'fetch'>,
  schedule: { id?: string; organizationId: string; groupOptions?: unknown },
  content: ContentRow,
  groups: GroupRow[],
  at: Date,
  opts: { allowAiCalls: boolean },
): Promise<PreparedGroups | null> {
  if (!groups.length) return null;
  const settings = await loadProtectionSettings(deps.prisma, schedule.organizationId);
  const options = parseGroupOptions(schedule.groupOptions);
  // The schedule's groups were chosen by a person: include both platforms they picked from.
  const ranked = await rankGroups(deps, {
    content,
    groups,
    options: { ...options, includeFacebook: true, includeLinkedin: true },
    settings,
    at,
    allowAiCalls: opts.allowAiCalls,
    scheduleId: schedule.id ?? null,
  });
  const { keep, dropped } = selectForRun(ranked.groups, options, ranked.minScore);
  return {
    keep,
    dropped,
    options,
    limits: settings.groupLimits,
    enforceDailyLimit: settings.enforceDailyLimit,
    aiNote: ranked.aiNote,
  };
}

interface ScheduleLike {
  id: string;
  organizationId: string;
  accountIds: string[];
  destinationIds: string[];
  groupIds: string[];
  captions: unknown;
  /** X through Buffer: whether a long caption may become a thread. */
  providerOptions?: unknown;
}

/**
 * Works out where one run goes: each account automatically when its platform's API can publish
 * this content, otherwise as a manual task; each manual destination as a manual task.
 * Photos are cut (once) before the transaction that records the run.
 */
export async function planRun(
  deps: Pick<SocialDeps, 'prisma' | 'store'>,
  schedule: ScheduleLike,
  content: {
    id: string;
    caption: string;
    hashtags: string;
    linkUrl: string | null;
    whatsappUrl: string | null;
    /** The publication format (ADR 0062); missing or `auto`: by the files, as before. */
    postType?: string | null;
    media: FileRow[];
  },
  /** Previews: say where it goes without cutting photos. */
  opts: { skipCuts?: boolean } = {},
): Promise<RunPlan> {
  const plan: RunPlan = { targets: [], manual: [], tooLong: [], groups: [] };
  const buffer = bufferProviderOptionsSchema.safeParse(schedule.providerOptions ?? {}).data;
  const where = await resolveDestinations(deps.prisma, schedule.organizationId, schedule);
  const overrides = new Map(
    ((schedule.captions ?? []) as { accountId: string; caption: string }[]).map((c) => [
      c.accountId,
      c.caption,
    ]),
  );
  const base = composeCaption(content);
  const accounts = await deps.prisma.socialAccount.findMany({
    where: { id: { in: where.accountIds }, organizationId: schedule.organizationId },
    select: {
      id: true,
      name: true,
      platform: true,
      enabled: true,
      credentialsEnc: true,
      parentId: true,
      publishVia: true,
    },
  });
  // Accounts that publish through Buffer (ADR 0070, 0071) have no token of their own: they are
  // ready while their Buffer channel is authorised; the Buffer queue says why when it is not.
  const bufferLinked = new Set(
    (
      await deps.prisma.socialBufferChannel.findMany({
        where: {
          organizationId: schedule.organizationId,
          authorized: true,
          accountId: { in: accounts.filter((a) => a.publishVia === 'buffer').map((a) => a.id) },
        },
        select: { accountId: true },
      })
    ).flatMap((c) => (c.accountId ? [c.accountId] : [])),
  );
  // An Instagram account has no token of its own: it publishes with its Facebook Page's token
  // (ADR 0057), so it can publish while that Page is connected and switched on.
  const parentIds = [...new Set(accounts.flatMap((a) => (a.parentId ? [a.parentId] : [])))];
  const parents = new Map(
    (parentIds.length
      ? await deps.prisma.socialAccount.findMany({
          where: { id: { in: parentIds }, organizationId: schedule.organizationId },
          select: { id: true, enabled: true, credentialsEnc: true },
        })
      : []
    ).map((p) => [p.id, Boolean(p.enabled && p.credentialsEnc)]),
  );
  const contentType = (CONTENT_POST_TYPES as readonly string[]).includes(content.postType ?? 'auto')
    ? ((content.postType ?? 'auto') as ContentPostType)
    : 'auto';
  /** Photos to cut: each file with the sizes it is cut to, and the targets that wait for them. */
  const cutsWanted: {
    target: RunPlan['targets'][number];
    files: FileRow[];
    width: number;
    height: number;
  }[] = [];
  for (const a of accounts) {
    const video = fileForPlatform(content.media, 'video', a.platform);
    const photos = filesForPlatform(content.media, 'image', a.platform);
    const info = SOCIAL_PLATFORM_INFO[a.platform];
    const written = overrides.get(a.id) ?? base;
    // TikTok and Pinterest take short captions: a longer one is shortened for them (ADR 0071).
    const caption =
      a.platform === 'tiktok' || a.platform === 'pinterest'
        ? bufferCaption(a.platform, written)
        : written;
    const adapter = adapterFor(a.platform);
    const manual = (reason: string) =>
      plan.manual.push({
        destinationId: null,
        kind: a.platform,
        name: a.name,
        url: null,
        reason,
        caption,
      });
    const viaBuffer = a.publishVia === 'buffer' && isBufferPlatform(a.platform);
    const connected = viaBuffer
      ? bufferLinked.has(a.id)
      : a.parentId
        ? (parents.get(a.parentId) ?? false)
        : Boolean(a.credentialsEnc);
    if (!a.enabled || !connected) {
      manual(
        a.parentId
          ? 'The account or its Facebook Page is switched off or disconnected in Settings → Social media.'
          : 'The account is switched off or disconnected in Settings → Social media.',
      );
      continue;
    }
    const type = resolvePostType(contentType, a.platform, {
      photos: photos.length,
      videos: video ? 1 : 0,
    });
    const spec = formatSpec(a.platform, type, viaBuffer ? 'buffer' : 'direct');
    if (!spec && contentType === 'auto' && type === 'text') {
      // Automatic post with no files, on a platform without text posts (Instagram).
      manual(`${info.label} needs a photo or a video; this content has neither.`);
      continue;
    }
    if (!spec) {
      manual(
        `${info.label} does not offer ${POST_TYPE_LABEL[type]}; choose another format for it.`,
      );
      continue;
    }
    if (spec.support === 'assisted') {
      manual(spec.note ?? `${info.label} ${POST_TYPE_LABEL[type]}: posted by hand.`);
      continue;
    }
    if ((!info.publish && !info.publishVideo) || (!viaBuffer && !adapter?.publish)) {
      manual(`${info.label} does not allow publishing through its API for this account yet.`);
      continue;
    }
    const problem = mediaProblem(
      type,
      { photos: photos.length, videos: video ? 1 : 0 },
      spec.maxPhotos,
    );
    if (problem) {
      manual(`${info.label} ${POST_TYPE_LABEL[type]}: ${problem}`);
      continue;
    }
    const usesVideo =
      Boolean(video) &&
      (type === 'video' ||
        type === 'reel' ||
        type === 'short' ||
        type === 'story' ||
        type === 'pin');
    if (usesVideo && !viaBuffer && !adapter?.publishesVideo) {
      manual(
        `Videos to ${info.label} are published by hand (the CRM publishes videos to Facebook, Instagram and YouTube).`,
      );
      continue;
    }
    // X counts 280 weighted characters; only when a person chose it does a longer caption go out
    // as a thread, through Buffer (ADR 0070, 0074).
    const problem280 =
      a.platform === 'x'
        ? (xCaptionProblem(caption, { threads: viaBuffer && Boolean(buffer?.longAsThread) }) ??
          (viaBuffer
            ? ((buffer?.thread ?? [])
                .map((p) => xCaptionProblem(p, { threads: false }))
                .find(Boolean) ?? null)
            : null))
        : caption.length > info.captionMax
          ? `The caption is longer than ${info.label}'s ${String(info.captionMax)} characters: shorten it there.`
          : null;
    if (problem280) {
      if (a.platform === 'x')
        plan.tooLong.push({ accountId: a.id, name: a.name, caption, message: problem280 });
      manual(problem280);
      continue;
    }
    const target: RunPlan['targets'][number] = {
      accountId: a.id,
      platform: a.platform,
      caption,
      imageKey: null,
      width: null,
      height: null,
      videoKey: usesVideo && video ? video.storageKey : null,
      postType: type,
      extraImageKeys: [],
      fingerprint: postFingerprint(
        caption,
        content.media.flatMap((m) => (m.sha256 ? [m.sha256] : [])),
      ),
    };
    plan.targets.push(target);
    if (!usesVideo && type !== 'text' && photos.length) {
      const many = type === 'multi_photo' || type === 'carousel';
      const max = Math.min(spec.maxPhotos ?? 10, 10);
      cutsWanted.push({
        target,
        files: many ? photos.slice(0, max) : photos.slice(0, 1),
        width: spec.width || info.image.width,
        height: spec.height || info.image.height,
      });
    }
  }
  if (!opts.skipCuts) {
    for (const want of cutsWanted) {
      const keys: string[] = [];
      for (const file of want.files) {
        const cuts = await ensureCutSizes(deps, file, [{ width: want.width, height: want.height }]);
        const key = cuts[`${String(want.width)}x${String(want.height)}`];
        if (key) keys.push(key);
      }
      want.target.imageKey = keys[0] ?? null;
      want.target.width = keys[0] ? want.width : null;
      want.target.height = keys[0] ? want.height : null;
      want.target.extraImageKeys = keys.slice(1);
    }
  }
  const destinations = where.destinationIds.length
    ? await deps.prisma.socialDestination.findMany({
        where: {
          id: { in: where.destinationIds },
          organizationId: schedule.organizationId,
          deletedAt: null,
        },
      })
    : [];
  for (const d of destinations) {
    // Groups are checked, scored and paced per run (ADR 0054), switched-off ones included so
    // the run records why they were left out.
    if (d.kind === 'facebook_group' || d.kind === 'linkedin_group') {
      plan.groups.push(d);
      continue;
    }
    if (!d.enabled) continue;
    const info =
      (
        MANUAL_DESTINATION_INFO as Partial<
          Record<string, (typeof MANUAL_DESTINATION_INFO)['other']>
        >
      )[d.kind] ?? MANUAL_DESTINATION_INFO.other;
    plan.manual.push({
      destinationId: d.id,
      kind: d.kind,
      name: d.name,
      url: d.url,
      reason: `${info.label}: no official publishing API is available, so it is posted by hand.`,
      caption: base,
    });
  }
  return plan;
}

/**
 * Records one run as a post (status scheduled, or manual when nothing goes out automatically)
 * with its targets and manual tasks. Accounts blocked by the posting rules are kept as skipped
 * targets with the reason. Returns null when the run already exists.
 */
export async function recordRun(
  tx: Tx,
  input: {
    organizationId: string;
    scheduleId: string | null;
    contentId: string;
    title: string;
    slot: Date;
    plan: RunPlan;
    settings: SocialPublishingSettings;
    createdBy: string | null;
    approvedBy: string | null;
    /** The content's caption parts, for group posts' tracked links (ADR 0054). */
    content?: {
      caption: string;
      hashtags: string;
      linkUrl: string | null;
      whatsappUrl: string | null;
    };
    groups?: PreparedGroups | null;
    /** X through Buffer (ADR 0070): the schedule's mode and thread, kept on the post. */
    providerOptions?: Prisma.JsonValue | null;
    allowDuplicate?: boolean;
  },
): Promise<{ postId: string; targets: number; skipped: number; manual: number } | null> {
  if (input.scheduleId) {
    const exists = await tx.socialPost.findUnique({
      where: { scheduleId_slotAt: { scheduleId: input.scheduleId, slotAt: input.slot } },
      select: { id: true },
    });
    if (exists) return null;
  }
  const targets: (RunPlan['targets'][number] & { skip: string | null; notBefore: Date | null })[] =
    [];
  const holds = input.plan.targets.length ? await openHolds(tx, input.organizationId) : null;
  for (const t of input.plan.targets) {
    const held = holds?.accounts.get(t.accountId);
    // A pause that ends by itself, or by connecting the account again, does not lose the post:
    // it waits and goes out afterwards (ADR 0074).
    if (held && !holds?.waiting.has(t.accountId)) {
      targets.push({ ...t, skip: `${PAUSED_PREFIX} ${held}`, notBefore: null });
      continue;
    }
    const at = await freeSlotFor(tx, {
      organizationId: input.organizationId,
      accountId: t.accountId,
      slot: input.slot,
      settings: input.settings,
    });
    const skip = await complianceBlock(tx, {
      organizationId: input.organizationId,
      accountId: t.accountId,
      contentId: input.contentId,
      fingerprint: t.fingerprint,
      slot: at,
      settings: input.settings,
      scheduleId: input.scheduleId,
      allowDuplicate: input.allowDuplicate ?? false,
    });
    targets.push({ ...t, skip, notBefore: !skip && at > input.slot ? at : null });
  }
  const live = targets.filter((t) => !t.skip).length;
  const groupTasks = input.groups ? await groupTaskRows(tx, input) : [];
  const status = live
    ? 'scheduled'
    : input.plan.manual.length || groupTasks.length
      ? 'manual'
      : 'failed';
  const post = await tx.socialPost.create({
    data: {
      organizationId: input.organizationId,
      status,
      source: input.scheduleId ? 'schedule' : 'library',
      brief: input.title,
      caption: targets[0]?.caption ?? input.plan.manual[0]?.caption ?? null,
      withImage: targets.some((t) => t.imageKey),
      scheduledFor: input.slot,
      contentId: input.contentId,
      scheduleId: input.scheduleId,
      slotAt: input.scheduleId ? input.slot : null,
      ...(input.providerOptions ? { providerOptions: input.providerOptions } : {}),
      createdBy: input.createdBy,
      decidedBy: input.approvedBy,
      decidedAt: input.approvedBy ? new Date() : null,
      // Nothing to approve: the schedule was approved. Failure alerts reuse this mark.
      notifiedAt: new Date(),
      error:
        !live && targets.length
          ? `Every account was skipped: ${targets.map((t) => t.skip).join(' ')}`.slice(0, 1000)
          : null,
      targets: {
        create: targets.map((t) => ({
          organizationId: input.organizationId,
          accountId: t.accountId,
          platform: t.platform,
          caption: t.caption,
          imageKey: t.imageKey,
          width: t.width,
          height: t.height,
          videoKey: t.videoKey,
          postType: t.postType,
          extraImageKeys: t.extraImageKeys,
          fingerprint: t.fingerprint,
          notBefore: t.notBefore,
          status: t.skip ? 'skipped' : 'pending',
          error: t.skip,
        })),
      },
      manualTasks: {
        create: [
          ...input.plan.manual.map((m) => ({
            organizationId: input.organizationId,
            destinationId: m.destinationId,
            kind: m.kind,
            destinationName: m.name,
            destinationUrl: m.url,
            reason: m.reason,
            caption: m.caption,
            dueAt: input.slot,
          })),
          ...groupTasks,
        ],
      },
    },
  });
  return {
    postId: post.id,
    targets: live,
    skipped: targets.length - live,
    manual: input.plan.manual.length + groupTasks.filter((g) => g.status === 'pending').length,
  };
}

const GROUP_REASON =
  'Facebook and LinkedIn offer no official API to post in groups, so it is posted by hand.';

/**
 * A run's group tasks: the kept groups get times within the limits (under a per-business lock,
 * counting what is already planned), each with its reference code; groups left out are kept as
 * skipped tasks with the reason, so the history shows why.
 */
async function groupTaskRows(
  tx: Tx,
  input: {
    organizationId: string;
    slot: Date;
    content?: {
      caption: string;
      hashtags: string;
      linkUrl: string | null;
      whatsappUrl: string | null;
    };
    groups?: PreparedGroups | null;
  },
) {
  const g = input.groups;
  if (!g) return [];
  await lockGroupPlanning(tx, input.organizationId);
  const existing = g.limits
    ? await existingGroupTimes(tx, input.organizationId, input.slot)
    : new Map<string, number[]>();
  const paced = paceGroups(g.keep, input.slot, g.limits, g.options, existing, g.enforceDailyLimit);
  const parts = input.content ?? { caption: '', hashtags: '', linkUrl: null, whatsappUrl: null };
  const row = (r: RankedGroup, status: string, dueAt: Date, note: string | null) => {
    const ref = status === 'pending' ? uniqueRef() : null;
    return {
      organizationId: input.organizationId,
      destinationId: r.destinationId,
      kind: r.kind,
      destinationName: r.name,
      destinationUrl: r.url,
      reason: GROUP_REASON,
      caption: ref ? groupCaption(parts, r.kind, ref) : composeCaption(parts),
      dueAt,
      status,
      score: r.score,
      refCode: ref,
      identityId: r.identityId,
      note,
      ...(status === 'skipped' ? { notifiedAt: new Date() } : {}),
    };
  };
  return [
    ...paced.planned.map((p) => row(p.group, 'pending', p.at, null)),
    ...paced.dropped.map((d) => row(d.group, 'skipped', input.slot, d.reason)),
    ...g.dropped.map((d) => row(d.group, 'skipped', input.slot, d.reason)),
  ];
}

/**
 * Due runs of active schedules become posts. Each schedule row is locked while its run is made
 * (`FOR UPDATE SKIP LOCKED`), the post is unique per schedule and run, and the next run is
 * computed from the rule, so schedules carry on after restarts and deployments. Runs missed for
 * longer than the business's catch-up time (server down) are skipped, not posted late in a burst.
 */
/**
 * The library post for a schedule's next run (ADR 0056): with a rotation, run n posts item
 * n mod length of [content, ...rotation]; an item that was deleted or archived since is passed
 * over for the next one, and the schedule's own content is the fallback.
 */
type ContentWithMedia = Prisma.SocialContentGetPayload<{
  include: { media: { orderBy: { position: 'asc' } } };
}>;

export async function rotationContent(
  deps: Pick<SocialDeps, 'prisma'>,
  schedule: {
    organizationId: string;
    contentId: string;
    runCount: number;
    rotationContentIds: string[];
    content: ContentWithMedia;
  },
): Promise<ContentWithMedia> {
  const ids = [schedule.contentId, ...schedule.rotationContentIds];
  if (ids.length === 1) return schedule.content;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[(schedule.runCount + i) % ids.length] ?? schedule.contentId;
    if (id === schedule.contentId) return schedule.content;
    const c = await deps.prisma.socialContent.findFirst({
      where: {
        id,
        organizationId: schedule.organizationId,
        deletedAt: null,
        status: { not: 'archived' },
      },
      include: { media: { orderBy: { position: 'asc' } } },
    });
    if (c) return c;
  }
  return schedule.content;
}

/** A run is never missed for being a few minutes late: the sweep itself takes that long. */
export const MIN_CATCH_UP_MINUTES = 5;

/**
 * How late a run may still go out. "Catch up after downtime" is about downtime; even at 0 a
 * run picked up by the next sweep, seconds after its time, still goes out.
 */
export function catchUpWindow(settings: Pick<SocialPublishingSettings, 'catchUpMinutes'>): number {
  return Math.max(settings.catchUpMinutes, MIN_CATCH_UP_MINUTES) * 60_000;
}

export async function sweepSchedules(
  deps: Pick<SocialDeps, 'prisma' | 'store' | 'keyring' | 'fetch'>,
  now = new Date(),
): Promise<{ runs: number; missed: number; completed: number; errors: number }> {
  const result = { runs: 0, missed: 0, completed: 0, errors: 0 };
  const due = await deps.prisma.socialSchedule.findMany({
    where: { status: 'active', nextRunAt: { lte: now } },
    select: { id: true },
    orderBy: { nextRunAt: 'asc' },
    take: 20,
  });
  for (const { id } of due) {
    try {
      const schedule = await deps.prisma.socialSchedule.findUniqueOrThrow({
        where: { id },
        include: { content: { include: { media: { orderBy: { position: 'asc' } } } } },
      });
      if (schedule.status !== 'active' || !schedule.nextRunAt) continue;
      const settings = await loadPublishingSettings(deps.prisma, schedule.organizationId);
      const content = await rotationContent(deps, schedule);
      // Caption overrides were written for the schedule's own content, not for rotated posts.
      const plan = await planRun(
        deps,
        content.id === schedule.contentId ? schedule : { ...schedule, captions: [] },
        content,
      );
      // Groups are revalidated before every run, recurring ones included (ADR 0054).
      const groups = await prepareGroups(deps, schedule, content, plan.groups, schedule.nextRunAt, {
        allowAiCalls: true,
      });
      const outcome = await deps.prisma.$transaction(
        async (tx) => {
          const locked = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM social_schedules
            WHERE id = ${id}::uuid AND status = 'active' AND next_run_at <= ${now}
            FOR UPDATE SKIP LOCKED`;
          if (!locked.length) return null;
          const fresh = await tx.socialSchedule.findUniqueOrThrow({ where: { id } });
          const rule =
            fresh.kind === 'recurring' && fresh.recurrence
              ? recurrenceSchema.parse(fresh.recurrence)
              : null;
          let slot: Date | null = fresh.nextRunAt;
          let runs = fresh.runCount;
          let made = 0;
          let missed = 0;
          const catchUp = catchUpWindow(settings);
          // Catch up at most the runs inside the catch-up window; older ones are skipped.
          while (slot && slot.getTime() <= now.getTime()) {
            /** A slot already recorded (a replay after a restart) does not count again. */
            let counted = true;
            if (now.getTime() - slot.getTime() > catchUp && fresh.kind !== 'now') {
              missed++;
              await appendAudit(tx, {
                organizationId: fresh.organizationId,
                actorType: 'system',
                action: 'social_schedule.run_missed',
                entityType: 'social_schedule',
                entityId: id,
                outcome: 'failure',
                metadata: { slot: slot.toISOString() },
              });
            } else {
              const r = await recordRun(tx, {
                organizationId: fresh.organizationId,
                scheduleId: id,
                contentId: content.id,
                title: schedule.name ?? content.title,
                slot,
                plan,
                settings,
                createdBy: fresh.createdBy,
                approvedBy: fresh.approvedBy,
                content,
                groups,
                providerOptions: fresh.providerOptions,
                allowDuplicate: fresh.allowDuplicate,
              });
              if (!r) counted = false;
              else {
                made++;
                await appendAudit(tx, {
                  organizationId: fresh.organizationId,
                  actorType: 'system',
                  action: 'social_schedule.run',
                  entityType: 'social_schedule',
                  entityId: id,
                  metadata: { slot: slot.toISOString(), ...r },
                });
              }
            }
            if (counted) runs++;
            slot = rule ? nextOccurrence(rule, fresh.timeZone, slot, runs) : null;
          }
          const finished = !slot;
          await tx.socialSchedule.update({
            where: { id },
            data: {
              runCount: runs,
              lastRunAt: now,
              lastError: null,
              nextRunAt: slot,
              ...(finished ? { status: 'completed' } : {}),
              version: { increment: 1 },
            },
          });
          return { made, missed, finished };
        },
        { timeout: 30_000 },
      );
      if (!outcome) continue;
      result.runs += outcome.made;
      result.missed += outcome.missed;
      if (outcome.finished) result.completed++;
    } catch (e) {
      result.errors++;
      await scheduleRunFailed(deps, id, e, now).catch(() => undefined);
    }
  }
  return result;
}

/**
 * A run that could not be prepared (a photo that cannot be cut, storage or AI down…) is tried
 * again on the next sweeps while it is inside the catch-up window. The reason is kept on the
 * schedule so Scheduled Posts shows it. Once the run is too old it is recorded as missed and the
 * schedule moves on to its next run, so one bad day never stops a daily schedule (ADR 0061).
 */
async function scheduleRunFailed(
  deps: Pick<SocialDeps, 'prisma'>,
  id: string,
  e: unknown,
  now: Date,
): Promise<void> {
  const s = await deps.prisma.socialSchedule.findUnique({ where: { id } });
  if (!s?.nextRunAt || s.status !== 'active') return;
  const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
  const settings = await loadPublishingSettings(deps.prisma, s.organizationId);
  const tooOld = now.getTime() - s.nextRunAt.getTime() > catchUpWindow(settings);
  if (!tooOld) {
    if (s.lastError !== message)
      await deps.prisma.socialSchedule.update({ where: { id }, data: { lastError: message } });
    return;
  }
  const rule = s.kind === 'recurring' && s.recurrence ? recurrenceSchema.parse(s.recurrence) : null;
  const next = rule ? nextOccurrence(rule, s.timeZone, now, s.runCount) : null;
  await deps.prisma.$transaction(async (tx) => {
    await tx.socialSchedule.update({
      where: { id },
      data: {
        lastError: message,
        nextRunAt: next,
        ...(next ? {} : { status: 'completed' }),
        version: { increment: 1 },
      },
    });
    await appendAudit(tx, {
      organizationId: s.organizationId,
      actorType: 'system',
      action: 'social_schedule.run_missed',
      entityType: 'social_schedule',
      entityId: id,
      outcome: 'failure',
      metadata: { slot: s.nextRunAt?.toISOString() ?? null, error: message },
    });
  });
}

/**
 * Manual publishing tasks that are due within 15 minutes and whose people were not reminded:
 * claimed once, with who to remind (the schedule's author and everyone who approves posts).
 */
export async function claimManualReminders(
  deps: Pick<SocialDeps, 'prisma'>,
  now = new Date(),
): Promise<{ taskId: string; title: string; destination: string; userIds: string[] }[]> {
  const tasks = await deps.prisma.socialManualTask.findMany({
    where: {
      status: 'pending',
      notifiedAt: null,
      dueAt: { lte: new Date(now.getTime() + 15 * 60_000) },
    },
    include: { post: { select: { brief: true, createdBy: true, organizationId: true } } },
    take: 50,
  });
  const out: { taskId: string; title: string; destination: string; userIds: string[] }[] = [];
  for (const t of tasks) {
    const claim = await deps.prisma.socialManualTask.updateMany({
      where: { id: t.id, notifiedAt: null },
      data: { notifiedAt: now },
    });
    if (!claim.count) continue;
    const users = await deps.prisma.user.findMany({
      where: {
        organizationId: t.organizationId,
        status: 'active',
        deletedAt: null,
        roles: {
          some: { role: { permissions: { some: { permissionKey: 'social_post.approve' } } } },
        },
      },
      select: { id: true },
    });
    const ids = new Set(users.map((u) => u.id));
    if (t.post.createdBy) ids.add(t.post.createdBy);
    out.push({
      taskId: t.id,
      title: t.post.brief,
      destination: t.destinationName,
      userIds: [...ids],
    });
  }
  return out;
}

/** The first run of a schedule from now (once/manual: its start; recurring: the rule's next). */
export function firstRun(
  s: {
    kind: string;
    startAt: Date | null;
    timeZone: string;
    recurrence: unknown;
  },
  now = new Date(),
): Date | null {
  if (s.kind === 'now') return now;
  if (s.kind === 'once' || s.kind === 'manual') return s.startAt;
  if (s.kind === 'recurring' && s.recurrence) {
    const rule = recurrenceSchema.parse(s.recurrence);
    return nextOccurrence(rule, s.timeZone, new Date(now.getTime() - 1), 0);
  }
  return null;
}
