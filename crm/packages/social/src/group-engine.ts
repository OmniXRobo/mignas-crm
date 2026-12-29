import { appendAudit, type Prisma, type PrismaClient } from '@flydesk/db';
import {
  composeCaption,
  GROUP_REF_PATTERN,
  type GroupKind,
  type GroupLimits,
  type GroupOptions,
  groupOptionsSchema,
  type GroupRecommendation,
  type GroupRecommendResult,
  type HoldKind,
  isGroupKind,
  RECONNECT_HOLDS,
  SOCIAL_PROTECTION_DEFAULTS,
  SOCIAL_PROTECTION_SETTINGS_KEY,
  type SocialProtectionSettings,
  socialProtectionSettingsSchema,
} from '@flydesk/shared';
import sharp from 'sharp';
import { z } from 'zod';
import { aiView, askText, loadAiSettings, usageRecorder } from './ai.js';
import {
  breakdownFor,
  type ContentProfile,
  distribute,
  keywordMatch,
  newRefCode,
  trackedLink,
  weightedScore,
} from './groups.js';
import { SocialApiError } from './http.js';
import { loadPublishingSettings } from './library.js';
import { accessToken, decryptCredentials, renewToken } from './oauth.js';
import { auditRelease, dueHolds, holdRetryAt, releaseAccountHold } from './pauses.js';
import { settlePost } from './posts.js';
import type { SocialDeps } from './types.js';

/**
 * Group automation with the database (ADR 0054): ranks a library's Facebook and LinkedIn groups
 * for one post, revalidates them before every run, gives each group post a time within the
 * business's limits, and keeps publishing holds (account protection). Group posts are always
 * assisted manual tasks: neither platform has an official API to post in groups.
 */

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;

export async function loadProtectionSettings(
  db: Db,
  organizationId: string,
): Promise<SocialProtectionSettings> {
  const row = await db.appSetting.findUnique({
    where: { organizationId_key: { organizationId, key: SOCIAL_PROTECTION_SETTINGS_KEY } },
  });
  const parsed = socialProtectionSettingsSchema.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : SOCIAL_PROTECTION_DEFAULTS;
}

/** Task statuses that count as a publication planned or made (limits, frequency, repeats). */
export const LIVE_TASK = ['pending', 'done', 'moderation', 'held'];

export interface GroupRow {
  id: string;
  organizationId: string;
  kind: string;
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
  promotion: string;
  rulesNote: string | null;
  membership: string;
  permission: string;
  activity: string;
  minDaysBetweenPosts: number | null;
  identityIds: string[];
  updatedAt: Date;
  deletedAt: Date | null;
}

export interface IdentityRow {
  id: string;
  name: string;
  kind: string;
  enabled: boolean;
}

/** The business's posting accounts that are not deleted (ADR 0058). */
export async function groupIdentities(db: Db, organizationId: string): Promise<IdentityRow[]> {
  return db.socialGroupIdentity.findMany({
    where: { organizationId, deletedAt: null },
    select: { id: true, name: true, kind: true, enabled: true },
    orderBy: { createdAt: 'asc' },
  });
}

/** Limits count per platform and posting account (ADR 0058). */
export const paceScope = (kind: string, identityId: string | null): string =>
  `${kind}:${identityId ?? '-'}`;

export interface ContentRow extends ContentProfile {
  id: string;
  organizationId: string;
  version: number;
  linkUrl: string | null;
  whatsappUrl: string | null;
  media: { kind: string; storageKey: string; name: string }[];
}

/** Published, rejected and attributed leads per group (all content). */
export async function groupStats(
  db: Db,
  organizationId: string,
  ids: string[],
): Promise<Map<string, { published: number; rejected: number; leads: number; last: Date | null }>> {
  const out = new Map<
    string,
    { published: number; rejected: number; leads: number; last: Date | null }
  >();
  if (!ids.length) return out;
  const [tasks, leads] = await Promise.all([
    db.socialManualTask.groupBy({
      by: ['destinationId', 'status'],
      where: { organizationId, destinationId: { in: ids }, status: { in: ['done', 'rejected'] } },
      _count: { _all: true },
      _max: { doneAt: true },
    }),
    db.socialGroupLead.groupBy({
      by: ['destinationId'],
      where: { organizationId, destinationId: { in: ids } },
      _count: { _all: true },
    }),
  ]);
  for (const t of tasks) {
    if (!t.destinationId) continue;
    const row = out.get(t.destinationId) ?? { published: 0, rejected: 0, leads: 0, last: null };
    if (t.status === 'done') {
      row.published += t._count._all;
      row.last = t._max.doneAt ?? row.last;
    } else row.rejected += t._count._all;
    out.set(t.destinationId, row);
  }
  for (const l of leads) {
    if (!l.destinationId) continue;
    const row = out.get(l.destinationId) ?? { published: 0, rejected: 0, leads: 0, last: null };
    row.leads += l._count._all;
    out.set(l.destinationId, row);
  }
  return out;
}

export interface OpenHolds {
  accounts: Map<string, string>;
  /** Paused accounts whose pause ends by itself or by connecting again: their posts wait. */
  waiting: Set<string>;
  platforms: Map<string, string>;
  destinations: Map<string, string>;
}

export async function openHolds(db: Db, organizationId: string): Promise<OpenHolds> {
  const rows = await db.socialPublishingHold.findMany({
    where: { organizationId, resolvedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  const h: OpenHolds = {
    accounts: new Map(),
    waiting: new Set(),
    platforms: new Map(),
    destinations: new Map(),
  };
  for (const r of rows) {
    if (r.scope === 'account' && r.accountId) {
      h.accounts.set(r.accountId, r.message);
      if (r.retryAt || RECONNECT_HOLDS.includes(r.kind as HoldKind)) h.waiting.add(r.accountId);
    }
    if (r.scope === 'platform' && r.platform) h.platforms.set(r.platform, r.message);
    if (r.scope === 'destination' && r.destinationId)
      h.destinations.set(r.destinationId, r.message);
  }
  return h;
}

// ───────────── AI relevance ─────────────

const aiAnswerSchema = z.object({
  scores: z.array(
    z.object({
      id: z.string(),
      category: z.number().min(0).max(100),
      audience: z.number().min(0).max(100),
      conflict: z.boolean().default(false),
      reason: z.string().max(400).optional(),
    }),
  ),
});

function readJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new SocialApiError('The AI did not answer with scores.');
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new SocialApiError('The AI answer could not be read.');
  }
}

export function contentBrief(c: ContentRow): string {
  const video = c.media.find((m) => m.kind === 'video');
  return [
    `Title: ${c.title}`,
    c.caption ? `Caption: ${c.caption.slice(0, 2500)}` : '',
    c.hashtags ? `Hashtags: ${c.hashtags}` : '',
    c.category ? `Business category: ${c.category}` : '',
    c.products ? `Products and services: ${c.products}` : '',
    c.campaign ? `Campaign: ${c.campaign}` : '',
    c.objective ? `Marketing objective: ${c.objective}` : '',
    c.audience ? `Target audience: ${c.audience}` : '',
    c.targetCountries.length ? `Target countries: ${c.targetCountries.join(', ')}` : '',
    c.languages.length ? `Languages: ${c.languages.join(', ')}` : '',
    c.keywords ? `Keywords: ${c.keywords}` : '',
    video ? `The post includes a video (${video.name}); only its caption is described here.` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function groupPrompt(
  content: ContentRow,
  groups: { ref: string; g: GroupRow }[],
): { system: string; user: string } {
  const system = [
    'You match a business post to online community groups (Facebook and LinkedIn groups).',
    'Judge relevance strictly: a group about a different industry or audience scores low even if it is large or general.',
    'Answer with JSON only, no other text.',
  ].join(' ');
  const list = groups
    .map(({ ref, g }) =>
      [
        `${ref}: "${g.name}" (${g.kind === 'facebook_group' ? 'Facebook' : 'LinkedIn'} group)`,
        g.categories.length ? `  categories: ${g.categories.join(', ')}` : '',
        g.audience ? `  audience: ${g.audience}` : '',
        g.rulesNote ? `  posting rules: ${g.rulesNote.slice(0, 400)}` : '',
        g.notes ? `  notes: ${g.notes.slice(0, 300)}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n');
  const user = [
    `The post:\n${contentBrief(content)}`,
    `The groups:\n${list}`,
    'For every group give "category" (0-100: how well the group\'s topic fits the post\'s business category, products and services), "audience" (0-100: how well its members match the post\'s target audience), "conflict" (true only if the group\'s posting rules forbid this kind of promotional post) and a short "reason".',
    `Answer exactly as: {"scores": [{"id": "g1", "category": 0, "audience": 0, "conflict": false, "reason": "..."}]}`,
  ].join('\n\n');
  return { system, user };
}

/** The content's first photo, small, for the model to look at; null without one or storage. */
async function contentPhoto(
  deps: Pick<SocialDeps, 'store'>,
  c: ContentRow,
): Promise<Uint8Array | null> {
  const photo = c.media.find((m) => m.kind === 'image');
  if (!photo || !deps.store) return null;
  try {
    const bytes = await deps.store.bytes(photo.storageKey);
    return new Uint8Array(
      await sharp(bytes)
        .rotate()
        .resize(768, 768, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer(),
    );
  } catch {
    return null;
  }
}

/**
 * AI category and audience scores for these groups, from the cache when neither the content nor
 * the group changed since, otherwise asked of the business's text model (30 groups per request).
 * Returns the scores it has and, when the AI could not be used, why.
 */
export async function aiScores(
  deps: Pick<SocialDeps, 'prisma' | 'keyring' | 'store' | 'fetch'>,
  content: ContentRow,
  groups: GroupRow[],
  opts: { allowCalls: boolean },
): Promise<{
  scores: Map<
    string,
    { category: number; audience: number; conflict: boolean; reason: string | null }
  >;
  note: string | null;
  used: boolean;
}> {
  const scores = new Map<
    string,
    { category: number; audience: number; conflict: boolean; reason: string | null }
  >();
  if (!groups.length) return { scores, note: null, used: false };
  const cached = await deps.prisma.socialGroupScore.findMany({
    where: { contentId: content.id, destinationId: { in: groups.map((g) => g.id) } },
  });
  const byId = new Map(groups.map((g) => [g.id, g]));
  for (const c of cached) {
    const g = byId.get(c.destinationId);
    if (
      g &&
      c.contentVersion === content.version &&
      c.groupUpdatedAt.getTime() === g.updatedAt.getTime()
    )
      scores.set(c.destinationId, {
        category: c.category,
        audience: c.audience,
        conflict: c.conflict,
        reason: c.reason,
      });
  }
  const missing = groups.filter((g) => !scores.has(g.id));
  const anyCached = scores.size > 0;
  if (!missing.length) return { scores, note: null, used: true };
  const settings = await loadAiSettings(deps.prisma, content.organizationId);
  if (!aiView(settings).ready.text)
    return {
      scores,
      used: anyCached,
      note: 'AI is not set up (Settings → Social media), so topic and audience are matched by keywords.',
    };
  if (!opts.allowCalls) return { scores, used: anyCached, note: null };
  const photo = await contentPhoto(deps, content);
  const fetcher = deps.fetch ?? fetch;
  try {
    for (let i = 0; i < missing.length; i += 30) {
      const chunk = missing.slice(i, i + 30).map((g, n) => ({ ref: `g${String(n + 1)}`, g }));
      const { system, user } = groupPrompt(content, chunk);
      const answer = aiAnswerSchema.safeParse(
        readJson(
          await askText(
            fetcher,
            deps.keyring,
            settings,
            system,
            user,
            i === 0 ? photo : null,
            usageRecorder(deps.prisma, content.organizationId, 'groups'),
          ),
        ),
      );
      if (!answer.success) throw new SocialApiError('The AI answer is missing the scores.');
      const refs = new Map(chunk.map((c) => [c.ref, c.g]));
      for (const s of answer.data.scores) {
        const g = refs.get(s.id);
        if (!g) continue;
        const v = {
          category: Math.round(s.category),
          audience: Math.round(s.audience),
          conflict: s.conflict,
          reason: s.reason?.slice(0, 400) ?? null,
        };
        scores.set(g.id, v);
        const data = {
          organizationId: content.organizationId,
          contentVersion: content.version,
          groupUpdatedAt: g.updatedAt,
          ...v,
          provider: settings.textProvider,
          scoredAt: new Date(),
        };
        await deps.prisma.socialGroupScore.upsert({
          where: { contentId_destinationId: { contentId: content.id, destinationId: g.id } },
          create: { contentId: content.id, destinationId: g.id, ...data },
          update: data,
        });
      }
    }
    return { scores, note: null, used: true };
  } catch (e) {
    return {
      scores,
      used: scores.size > 0,
      note: `${e instanceof SocialApiError ? e.message : 'The AI could not be reached.'} Groups without an AI score are matched by keywords.`,
    };
  }
}

// ───────────── Ranking and eligibility ─────────────

export interface RankedGroup extends GroupRecommendation {
  /** The group's own frequency: not before this time (ms). */
  notBefore: number | null;
}

/** Every group of these kinds in the business's library that is not deleted. */
export async function libraryGroups(
  db: Db,
  organizationId: string,
  ids?: string[],
): Promise<GroupRow[]> {
  return db.socialDestination.findMany({
    where: {
      organizationId,
      deletedAt: null,
      kind: { in: ['facebook_group', 'linkedin_group'] },
      ...(ids ? { id: { in: ids } } : {}),
    },
    orderBy: { name: 'asc' },
  });
}

/**
 * Scores and checks groups for one post at time `at`: exclusions (switched off, blacklisted,
 * another company's group, rules forbid promotion, no posting permission, not a member,
 * publishing paused, posted before or too recently) and the 0–100 relevance.
 */
export async function rankGroups(
  deps: Pick<SocialDeps, 'prisma' | 'keyring' | 'store' | 'fetch'>,
  input: {
    content: ContentRow;
    groups: GroupRow[];
    options: GroupOptions;
    settings: SocialProtectionSettings;
    at: Date;
    allowAiCalls: boolean;
    /**
     * The schedule this run belongs to: its own earlier runs are the repeats the person asked
     * for (a post every day to the same groups), so they never count as duplicates (ADR 0061).
     */
    scheduleId?: string | null;
  },
): Promise<{ groups: RankedGroup[]; aiUsed: boolean; aiNote: string | null; minScore: number }> {
  const { content, options, settings, at } = input;
  const org = content.organizationId;
  const kinds = new Set<string>([
    ...(options.includeFacebook ? ['facebook_group'] : []),
    ...(options.includeLinkedin ? ['linkedin_group'] : []),
  ]);
  const groups = input.groups.filter((g) => isGroupKind(g.kind) && !g.deletedAt);
  const ids = groups.map((g) => g.id);
  const limits = settings.groupLimits;
  const [stats, holds, previous, recent, identities] = await Promise.all([
    groupStats(deps.prisma, org, ids),
    openHolds(deps.prisma, org),
    deps.prisma.socialManualTask.findMany({
      where: {
        organizationId: org,
        destinationId: { in: ids },
        status: { in: LIVE_TASK },
        post: {
          contentId: content.id,
          ...(input.scheduleId
            ? { OR: [{ scheduleId: null }, { scheduleId: { not: input.scheduleId } }] }
            : {}),
        },
      },
      select: { destinationId: true, status: true, dueAt: true, doneAt: true },
    }),
    deps.prisma.socialManualTask.groupBy({
      by: ['destinationId'],
      where: { organizationId: org, destinationId: { in: ids }, status: { in: LIVE_TASK } },
      _max: { dueAt: true },
    }),
    groupIdentities(deps.prisma, org),
  ]);
  const identityById = new Map(identities.map((i) => [i.id, i]));
  /** The first switched-on account that joined the group posts it (one post per group). */
  const postingIdentity = (g: GroupRow) =>
    g.identityIds.map((id) => identityById.get(id)).find((i) => i?.enabled) ?? null;
  const lastTask = new Map(recent.map((r) => [r.destinationId, r._max.dueAt]));
  const hardExcluded = (g: GroupRow): string | null => {
    if (!kinds.has(g.kind))
      return g.kind === 'facebook_group'
        ? 'Facebook groups are not included.'
        : 'LinkedIn groups are not included.';
    if (g.blacklisted) return `Blacklisted${g.blacklistReason ? `: ${g.blacklistReason}` : '.'}`;
    if (!g.enabled) return 'Switched off in the group library.';
    if (g.brand && content.brand && g.brand.toLowerCase() !== content.brand.toLowerCase())
      return `This group belongs to ${g.brand}'s library.`;
    if (g.promotion === 'prohibited') return "The group's rules do not allow promotional posts.";
    if (g.permission === 'cannot_post') return 'You cannot post in this group.';
    if (g.membership === 'not_member') return 'Not a member of this group.';
    if (g.membership === 'pending') return 'Membership request still pending.';
    const platformHold = holds.platforms.get(g.kind);
    if (platformHold) return `Group publishing on this platform is paused: ${platformHold}`;
    const groupHold = holds.destinations.get(g.id);
    if (groupHold) return `Publishing in this group is paused: ${groupHold}`;
    if (g.identityIds.some((id) => identityById.has(id)) && !postingIdentity(g))
      return 'Every account that joined this group is switched off.';
    return null;
  };
  const scored = groups.filter((g) => !hardExcluded(g));
  const ai = await aiScores(deps, content, scored, { allowCalls: input.allowAiCalls });
  const minScore = options.minScore ?? settings.minRelevance;
  const ranked: RankedGroup[] = groups.map((g) => {
    const st = stats.get(g.id) ?? { published: 0, rejected: 0, leads: 0, last: null };
    const semantic = ai.scores.get(g.id);
    const kw = keywordMatch(content, g);
    const breakdown = breakdownFor(content, g, semantic ?? kw, st);
    const score = weightedScore(breakdown);
    let exclusion = hardExcluded(g);
    if (!exclusion && semantic?.conflict)
      exclusion = "The AI found that the group's rules forbid this kind of post.";
    const mine = previous.filter((p) => p.destinationId === g.id);
    if (!exclusion && options.excludePublished && mine.some((p) => p.status === 'done'))
      exclusion = 'This content was already posted in this group.';
    if (!exclusion && limits) {
      const window = limits.duplicateWindowDays * 86_400_000;
      const near = mine.find(
        (p) => Math.abs((p.doneAt ?? p.dueAt).getTime() - at.getTime()) < window,
      );
      if (near)
        exclusion = `The same content goes to this group within ${String(limits.duplicateWindowDays)} days (duplicate prevention).`;
    }
    const notes: string[] = [];
    const who = postingIdentity(g);
    if (!who) notes.push('No posting account is linked: anyone with access can post it.');
    if (g.permission === 'needs_approval')
      notes.push("Posts wait for the group moderators' approval.");
    if (g.permission === 'unknown') notes.push('Posting permission not confirmed in the library.');
    if (g.promotion === 'limited')
      notes.push("Promotions are limited by the group's rules: check them before posting.");
    if (g.promotion === 'unknown') notes.push("The group's rules on promotion are not recorded.");
    let notBefore: number | null = null;
    const minDays = g.minDaysBetweenPosts ?? limits?.minDaysPerGroup ?? null;
    const last = lastTask.get(g.id) ?? st.last;
    if (minDays && last) {
      const next = last.getTime() + minDays * 86_400_000;
      if (next > at.getTime()) {
        notBefore = next;
        notes.push(
          `The group allows one post every ${String(minDays)} days: not before ${new Date(next).toISOString().slice(0, 10)}.`,
        );
      }
    }
    const eligible = !exclusion;
    return {
      destinationId: g.id,
      name: g.name,
      kind: g.kind as GroupKind,
      url: g.url,
      brand: g.brand,
      categories: g.categories,
      countries: g.countries,
      identityId: who?.id ?? null,
      identityName: who?.name ?? null,
      score,
      breakdown,
      basis: semantic ? 'ai' : 'keywords',
      reason:
        semantic?.reason ??
        `Matched by keywords: category ${String(breakdown.category)}, audience ${String(breakdown.audience)}, country ${String(breakdown.geography)}, language ${String(breakdown.language)}.`,
      eligible,
      exclusion,
      recommended: eligible && score >= minScore,
      notes,
      notBefore,
    };
  });
  ranked.sort(
    (a, b) =>
      Number(b.eligible) - Number(a.eligible) || b.score - a.score || a.name.localeCompare(b.name),
  );
  return { groups: ranked, aiUsed: ai.used, aiNote: ai.note, minScore };
}

export function recommendResult(r: Awaited<ReturnType<typeof rankGroups>>): GroupRecommendResult {
  return {
    minScore: r.minScore,
    aiUsed: r.aiUsed,
    aiNote: r.aiNote,
    groups: r.groups.map(({ notBefore: _n, ...g }) => g),
  };
}

/** The campaign's limits: its own where set, never above the business's. */
export function effectiveLimits(limits: GroupLimits, options: GroupOptions) {
  const min = (a: number | null, b: number) => (a === null ? b : Math.min(a, b));
  return {
    maxPer24h: min(options.maxPer24h, limits.maxPer24h),
    maxPerBatch: min(options.maxPerBatch, limits.maxPerBatch),
    maxPerCampaign: min(options.maxPerCampaign, limits.maxPerCampaign),
    minIntervalMinutes: limits.minIntervalMinutes,
    batchGapMinutes: limits.batchGapMinutes,
  };
}

export function parseGroupOptions(raw: unknown): GroupOptions {
  const p = groupOptionsSchema.safeParse(raw ?? {});
  return p.success ? p.data : groupOptionsSchema.parse({});
}

/**
 * Which of a run's chosen groups still qualify (revalidated now, before every recurrence) and in
 * what order: in "ai" mode only those still at or above the minimum relevance.
 */
export function selectForRun(
  ranked: RankedGroup[],
  options: GroupOptions,
  minScore: number,
): { keep: RankedGroup[]; dropped: { group: RankedGroup; reason: string }[] } {
  const keep: RankedGroup[] = [];
  const dropped: { group: RankedGroup; reason: string }[] = [];
  for (const g of ranked) {
    if (!g.eligible) dropped.push({ group: g, reason: g.exclusion ?? 'Not eligible.' });
    else if (options.mode === 'ai' && g.score < minScore)
      dropped.push({
        group: g,
        reason: `Relevance is ${String(g.score)}, below the minimum of ${String(minScore)}.`,
      });
    else keep.push(g);
  }
  return { keep, dropped };
}

/** Publications planned or made per platform and posting account, as times (ms), for the limits. */
export async function existingGroupTimes(
  db: Db,
  organizationId: string,
  from: Date,
): Promise<Map<string, number[]>> {
  const rows = await db.socialManualTask.findMany({
    where: {
      organizationId,
      kind: { in: ['facebook_group', 'linkedin_group'] },
      status: { in: LIVE_TASK },
      dueAt: { gte: new Date(from.getTime() - 86_400_000) },
    },
    select: { kind: true, identityId: true, dueAt: true, doneAt: true, status: true },
  });
  const out = new Map<string, number[]>();
  for (const r of rows) {
    const scope = paceScope(r.kind, r.identityId);
    const list = out.get(scope) ?? [];
    list.push((r.status === 'done' ? (r.doneAt ?? r.dueAt) : r.dueAt).getTime());
    out.set(scope, list);
  }
  return out;
}

export interface GroupTaskPlan {
  planned: { group: RankedGroup; at: Date }[];
  dropped: { group: RankedGroup; reason: string }[];
}

/**
 * When each kept group is posted: with limits set, paced from `slot` (best groups first, each
 * group's own frequency respected, overflow onto later days); without limits (not configured),
 * all at the run's time, as before ADR 0054.
 */
export function paceGroups(
  keep: RankedGroup[],
  slot: Date,
  limits: GroupLimits | null,
  options: GroupOptions,
  existing: Map<string, number[]>,
  /** "Enforce Daily Group Posting Limit" (ADR 0058): off, no 24-hour maximum applies. */
  enforceDailyLimit = true,
): GroupTaskPlan {
  if (!limits)
    return {
      planned: keep.map((g) => ({ group: g, at: slot })),
      dropped: [],
    };
  const lim = effectiveLimits(limits, options);
  const byId = new Map(keep.map((g) => [g.destinationId, g]));
  const NO_LIMIT = 1_000_000;
  const per24h = (kind: string) => {
    if (!enforceDailyLimit) return NO_LIMIT;
    const platform =
      kind === 'linkedin_group' ? (limits.maxPer24hLinkedin ?? limits.maxPer24h) : limits.maxPer24h;
    return options.maxPer24h === null ? platform : Math.min(options.maxPer24h, platform);
  };
  const r = distribute(
    keep.map((g) => ({
      id: g.destinationId,
      scope: paceScope(g.kind, g.identityId),
      max24h: per24h(g.kind),
      ...(g.notBefore ? { notBefore: g.notBefore } : {}),
    })),
    slot.getTime(),
    lim,
    existing,
  );
  return {
    planned: r.planned.flatMap((p) => {
      const g = byId.get(p.id);
      return g ? [{ group: g, at: new Date(p.at) }] : [];
    }),
    dropped: r.dropped.flatMap((d) => {
      const g = byId.get(d.id);
      return g ? [{ group: g, reason: d.reason }] : [];
    }),
  };
}

/** The caption for one group post: links carry the post's reference code. */
export function groupCaption(
  content: {
    caption: string;
    hashtags: string;
    linkUrl: string | null;
    whatsappUrl: string | null;
  },
  kind: string,
  ref: string,
): string {
  return composeCaption({
    ...content,
    linkUrl: content.linkUrl ? trackedLink(content.linkUrl, kind, ref) : null,
    whatsappUrl: content.whatsappUrl ? trackedLink(content.whatsappUrl, kind, ref) : null,
  });
}

/** Locks group planning for one business, so two runs at once cannot both use the same room. */
export async function lockGroupPlanning(tx: Tx, organizationId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`social_groups:${organizationId}`}))`;
}

export function uniqueRef(): string {
  return newRefCode();
}

// ───────────── Publishing holds ─────────────

const HOLD_TEXT: Record<HoldKind, string> = {
  token_expired: 'The sign-in expired: connect the account again in Settings → Social media.',
  permission: 'The platform refused permission to publish.',
  spam: 'The platform flagged the post as spam or blocked it for policy reasons.',
  rate_limit: "The platform's rate limit was reached.",
  failures: 'Several posts failed in a row.',
  warning: 'The platform warned the account used to post.',
  restriction: 'The platform restricted posting on the account used to post.',
  moderator_rejection: "The group's moderators rejected a post.",
  manual: 'Paused by an administrator.',
};

export function holdText(kind: HoldKind, detail?: string | null): string {
  return detail ? `${HOLD_TEXT[kind]} ${detail}`.slice(0, 500) : HOLD_TEXT[kind];
}

/**
 * Opens a hold unless the same scope already has an open one. Group tasks waiting in that scope
 * become "held" so nobody is reminded to post them; automatic targets simply wait.
 */
export async function openHold(
  tx: Tx,
  input: {
    organizationId: string;
    scope: 'account' | 'platform' | 'destination';
    accountId?: string | null;
    platform?: string | null;
    destinationId?: string | null;
    kind: HoldKind;
    message: string;
    createdBy?: string | null;
  },
): Promise<{ id: string; created: boolean }> {
  const where = {
    organizationId: input.organizationId,
    scope: input.scope,
    resolvedAt: null,
    ...(input.scope === 'account' ? { accountId: input.accountId ?? null } : {}),
    ...(input.scope === 'platform' ? { platform: input.platform ?? null } : {}),
    ...(input.scope === 'destination' ? { destinationId: input.destinationId ?? null } : {}),
  };
  const existing = await tx.socialPublishingHold.findFirst({ where });
  if (existing) return { id: existing.id, created: false };
  const now = new Date();
  const retryAt =
    input.scope === 'account' && input.accountId && !input.createdBy
      ? await holdRetryAt(tx, input.accountId, input.kind, now)
      : null;
  const h = await tx.socialPublishingHold.create({
    data: {
      retryAt,
      organizationId: input.organizationId,
      scope: input.scope,
      accountId: input.accountId ?? null,
      platform: input.platform ?? null,
      destinationId: input.destinationId ?? null,
      kind: input.kind,
      message: input.message.slice(0, 500),
      createdBy: input.createdBy ?? null,
    },
  });
  if (input.scope !== 'account')
    await tx.socialManualTask.updateMany({
      where: {
        organizationId: input.organizationId,
        status: 'pending',
        ...(input.scope === 'platform'
          ? { kind: input.platform ?? '' }
          : { destinationId: input.destinationId ?? '' }),
      },
      data: { status: 'held' },
    });
  await appendAudit(tx, {
    organizationId: input.organizationId,
    actorType: input.createdBy ? 'user' : 'system',
    ...(input.createdBy ? { actorId: input.createdBy } : {}),
    action: 'social_hold.opened',
    entityType: 'social_publishing_hold',
    entityId: h.id,
    outcome: 'failure',
    metadata: {
      scope: input.scope,
      kind: input.kind,
      accountId: input.accountId ?? null,
      platform: input.platform ?? null,
      destinationId: input.destinationId ?? null,
    },
  });
  return { id: h.id, created: true };
}

/**
 * Account protection that does not wait for a failed post (ADR 0054, 0074).
 *
 * An access token that ran out is renewed when the platform gave a refresh token (X's last two
 * hours, YouTube's one): only a sign-in that cannot be renewed pauses the account. Pauses that
 * only needed time (rate limits, repeated failures) and sign-in pauses whose token works again
 * are lifted here, and what waited goes out one post at a time.
 */
export async function sweepProtection(
  deps: Pick<SocialDeps, 'prisma'> & Partial<SocialDeps>,
  now = new Date(),
): Promise<{ opened: number; lifted: number }> {
  const full = deps.keyring ? (deps as SocialDeps) : null;
  let opened = 0;
  let lifted = 0;
  const expired = await deps.prisma.socialAccount.findMany({
    where: { enabled: true, credentialsEnc: { not: null }, tokenExpiresAt: { lte: now } },
    select: {
      id: true,
      organizationId: true,
      credentialsEnc: true,
      holds: { where: { resolvedAt: null }, select: { id: true } },
    },
    take: 100,
  });
  for (const a of expired) {
    if (a.holds.length) continue;
    if (full && a.credentialsEnc && isRenewable(full, a.credentialsEnc)) {
      try {
        await accessToken(full, a.id);
        continue;
      } catch (e) {
        // The platform is down, or the app is missing: not a reason to say the sign-in ended.
        if (!(e instanceof SocialApiError) || !e.authExpired) continue;
      }
    }
    const r = await deps.prisma.$transaction((tx) =>
      openHold(tx, {
        organizationId: a.organizationId,
        scope: 'account',
        accountId: a.id,
        kind: 'token_expired',
        message: holdText('token_expired'),
      }),
    );
    if (r.created) opened++;
  }
  for (const h of await dueHolds(deps.prisma, now)) {
    const accountId = h.accountId;
    if (!accountId) continue;
    const settings = await loadPublishingSettings(deps.prisma, h.organizationId);
    const note = 'Resumed automatically after waiting.';
    const r = await deps.prisma.$transaction(async (tx) => {
      const done = await releaseAccountHold(
        tx,
        { ...h, accountId },
        { by: null, note, waiting: 'recent', settings, now },
      );
      if (done) await auditRelease(tx, h, done, note);
      return done;
    });
    if (!r) continue;
    lifted++;
    for (const id of r.postIds) await settlePost(deps.prisma, id);
  }
  // Pauses opened when a renewable token merely ran out (before ADR 0074), or when the platform
  // refused it for a moment: tried again every hour.
  if (full) {
    const paused = await deps.prisma.socialPublishingHold.findMany({
      where: { scope: 'account', kind: 'token_expired', resolvedAt: null, createdBy: null },
      include: { account: { select: { id: true, enabled: true, credentialsEnc: true } } },
      take: 50,
    });
    for (const h of paused) {
      const a = h.account;
      if (!a?.enabled || !a.credentialsEnc || !isRenewable(full, a.credentialsEnc)) continue;
      const minute = Math.floor((now.getTime() - h.createdAt.getTime()) / 60_000);
      if (minute % 60 !== 1) continue;
      try {
        await renewToken(full, a.id);
      } catch {
        continue;
      }
      const settings = await loadPublishingSettings(deps.prisma, h.organizationId);
      const note = 'Resumed automatically: the sign-in was renewed.';
      const r = await deps.prisma.$transaction(async (tx) => {
        const done = await releaseAccountHold(
          tx,
          { ...h, accountId: a.id },
          { by: null, note, waiting: 'recent', settings, now },
        );
        if (done) await auditRelease(tx, h, done, note);
        return done;
      });
      if (!r) continue;
      lifted++;
      for (const id of r.postIds) await settlePost(deps.prisma, id);
    }
  }
  return { opened, lifted };
}

function isRenewable(deps: SocialDeps, blob: Uint8Array): boolean {
  try {
    return Boolean(decryptCredentials(deps.keyring, blob).refreshToken);
  } catch {
    return false;
  }
}

/** New holds whose administrators were not told yet, with who to tell (managers of social). */
export async function claimHoldAlerts(
  deps: Pick<SocialDeps, 'prisma'>,
  now = new Date(),
): Promise<{ holdId: string; message: string; userIds: string[] }[]> {
  const holds = await deps.prisma.socialPublishingHold.findMany({
    where: { notifiedAt: null, resolvedAt: null },
    take: 50,
  });
  const out: { holdId: string; message: string; userIds: string[] }[] = [];
  for (const h of holds) {
    const claim = await deps.prisma.socialPublishingHold.updateMany({
      where: { id: h.id, notifiedAt: null },
      data: { notifiedAt: now },
    });
    if (!claim.count) continue;
    const users = await deps.prisma.user.findMany({
      where: {
        organizationId: h.organizationId,
        status: 'active',
        deletedAt: null,
        roles: {
          some: {
            role: {
              permissions: {
                some: { permissionKey: { in: ['social_account.manage', 'social_post.approve'] } },
              },
            },
          },
        },
      },
      select: { id: true },
    });
    out.push({ holdId: h.id, message: h.message, userIds: users.map((u) => u.id) });
  }
  return out;
}

/**
 * Links a new lead to the group post it came from, by the reference code in its first message or
 * UTM campaign (ADR 0054). Called by lead routing inside its transaction: the lead's UTM source and
 * medium are filled in (when empty) so routing rules can send group leads to the right team.
 */
export async function groupLeadFacts(
  tx: Tx,
  organizationId: string,
  facts: {
    message: string | null;
    utmCampaign: string | null;
    utmSource: string | null;
    utmMedium: string | null;
  },
): Promise<{ taskId: string; refCode: string } | null> {
  const text = `${facts.utmCampaign ?? ''} ${facts.message ?? ''}`;
  const m = GROUP_REF_PATTERN.exec(text);
  if (!m) return null;
  const refCode = m[0];
  const task = await tx.socialManualTask.findFirst({
    where: { organizationId, refCode },
    select: { id: true, kind: true },
  });
  if (!task) return null;
  facts.utmSource ??= task.kind;
  facts.utmMedium ??= 'social_group';
  return { taskId: task.id, refCode };
}

export async function recordGroupLead(
  tx: Tx,
  input: { organizationId: string; leadIntakeId: string; taskId: string; refCode: string },
): Promise<void> {
  const task = await tx.socialManualTask.findUnique({
    where: { id: input.taskId },
    select: { destinationId: true, post: { select: { scheduleId: true, contentId: true } } },
  });
  if (!task) return;
  await tx.socialGroupLead.upsert({
    where: { leadIntakeId: input.leadIntakeId },
    create: {
      organizationId: input.organizationId,
      leadIntakeId: input.leadIntakeId,
      taskId: input.taskId,
      destinationId: task.destinationId,
      scheduleId: task.post.scheduleId,
      contentId: task.post.contentId,
      refCode: input.refCode,
    },
    update: {},
  });
}

// ───────────── AI categorising of the library ─────────────

const categorizeSchema = z.object({
  groups: z.array(
    z.object({
      id: z.string(),
      categories: z.array(z.string().max(60)).max(8).default([]),
      countries: z.array(z.string()).max(15).default([]),
      languages: z.array(z.string()).max(6).default([]),
      audience: z.string().max(300).nullable().optional(),
    }),
  ),
});

/**
 * Asks the business's text model to file groups by what their names and notes say: business
 * categories (reusing the library's existing ones where they fit), countries, languages and
 * audience. Only empty fields are filled; nothing a person entered is overwritten.
 */
export async function aiCategorize(
  deps: Pick<SocialDeps, 'prisma' | 'keyring' | 'fetch'>,
  organizationId: string,
  groups: GroupRow[],
): Promise<{ updated: number; note: string | null }> {
  if (!groups.length) return { updated: 0, note: null };
  const settings = await loadAiSettings(deps.prisma, organizationId);
  if (!aiView(settings).ready.text)
    return {
      updated: 0,
      note: 'AI is not set up (Settings → Social media): groups were not categorised.',
    };
  const known = await deps.prisma.socialDestination.findMany({
    where: { organizationId, deletedAt: null, kind: { in: ['facebook_group', 'linkedin_group'] } },
    select: { categories: true },
  });
  const existing = [...new Set(known.flatMap((k) => k.categories))].slice(0, 200);
  /** The business's own category list (ADR 0058): when set, only these names are used. */
  const own = (await loadProtectionSettings(deps.prisma, organizationId)).categories;
  const ownLower = new Map(own.map((c) => [c.toLowerCase(), c]));
  const fetcher = deps.fetch ?? fetch;
  let updated = 0;
  try {
    for (let i = 0; i < groups.length; i += 40) {
      const chunk = groups.slice(i, i + 40).map((g, n) => ({ ref: `g${String(n + 1)}`, g }));
      const system =
        'You file online community groups by topic for a marketing team. Answer with JSON only.';
      const user = [
        own.length
          ? `Use only these categories, exactly as written (a group can have several): ${own.join(', ')}`
          : existing.length
            ? `Categories already used (reuse these names where they fit): ${existing.join(', ')}`
            : '',
        `Groups:\n${chunk
          .map(
            ({ ref, g }) =>
              `${ref}: "${g.name}" (${g.kind === 'facebook_group' ? 'Facebook' : 'LinkedIn'})${g.notes ? ` notes: ${g.notes.slice(0, 300)}` : ''}`,
          )
          .join('\n')}`,
        'For each group give 1-4 short business categories (e.g. "Oil and gas", "Business investment", "UAE jobs"), the countries it targets as ISO 3166 alpha-2 codes (or "GCC", or "WW" for worldwide; empty if unclear), the languages of its members as ISO 639-1 codes (empty if unclear) and a short audience description.',
        'Answer exactly as: {"groups": [{"id": "g1", "categories": [], "countries": [], "languages": [], "audience": "..."}]}',
      ]
        .filter(Boolean)
        .join('\n\n');
      const parsed = categorizeSchema.safeParse(
        readJson(
          await askText(
            fetcher,
            deps.keyring,
            settings,
            system,
            user,
            null,
            usageRecorder(deps.prisma, organizationId, 'groups'),
          ),
        ),
      );
      if (!parsed.success) throw new SocialApiError('The AI answer is missing the categories.');
      const refs = new Map(chunk.map((c) => [c.ref, c.g]));
      for (const a of parsed.data.groups) {
        const g = refs.get(a.id);
        if (!g) continue;
        const countries = a.countries
          .map((c) => c.trim().toUpperCase())
          .filter((c) => /^[A-Z]{2}$/.test(c) || c === 'GCC' || c === 'WW');
        const languages = a.languages
          .map((l) => l.trim().toLowerCase())
          .filter((l) => /^[a-z]{2}$/.test(l));
        await deps.prisma.socialDestination.update({
          where: { id: g.id },
          data: {
            ...(g.categories.length
              ? {}
              : {
                  categories: [
                    ...new Set(
                      a.categories
                        .map((c) => c.trim())
                        .filter(Boolean)
                        .map((c) => (own.length ? (ownLower.get(c.toLowerCase()) ?? '') : c))
                        .filter(Boolean),
                    ),
                  ].slice(0, 8),
                }),
            ...(g.countries.length ? {} : { countries: [...new Set(countries)] }),
            ...(g.languages.length ? {} : { languages: [...new Set(languages)] }),
            ...(g.audience || !a.audience ? {} : { audience: a.audience.trim().slice(0, 300) }),
            categorizedAt: new Date(),
          },
        });
        updated++;
      }
    }
    return { updated, note: null };
  } catch (e) {
    return {
      updated,
      note: e instanceof SocialApiError ? e.message : 'The AI could not be reached.',
    };
  }
}
