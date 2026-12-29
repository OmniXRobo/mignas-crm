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
  const named = searchGroupKey(host, parts, u.searchParams);
  if (named) return named;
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

/**
 * A group known only by its name (a platform export often lists joined groups without their
 * address): saved with the platform's own group search for that name, so "Open group" still finds
 * it. The key is the name, so the same group is not added twice; when its real address is pasted
 * later, the group gets that key instead.
 */
export function groupSearchUrl(kind: GroupKind, name: string): string {
  const q = encodeURIComponent(name.replace(/\s+/g, ' ').trim());
  return kind === 'linkedin_group'
    ? `https://www.linkedin.com/search/results/groups/?keywords=${q}`
    : `https://www.facebook.com/search/groups/?q=${q}`;
}

/** True when a group was saved by name only (no address of its own yet). */
export function isNameOnlyGroupUrl(url: string): boolean {
  const k = groupUrlKey(url);
  return !!k && /^(fbname|liname):/.test(k.key);
}

function searchGroupKey(
  host: string,
  parts: string[],
  q: URLSearchParams,
): { kind: GroupKind; key: string; url: string } | null {
  const path = parts.map((p) => p.toLowerCase()).join('/');
  let kind: GroupKind | null = null;
  let name: string | null = null;
  if ((host === 'facebook.com' || host === 'fb.com') && path === 'search/groups') {
    kind = 'facebook_group';
    name = q.get('q');
  } else if (host === 'linkedin.com' && path === 'search/results/groups') {
    kind = 'linkedin_group';
    name = q.get('keywords');
  }
  if (!kind || !name) return null;
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 160);
  const key = groupNameKey(clean);
  if (!key) return null;
  return {
    kind,
    key: `${kind === 'linkedin_group' ? 'liname' : 'fbname'}:${key}`,
    url: groupSearchUrl(kind, clean),
  };
}

const text = (max: number) => z.string().trim().max(max).nullable().default(null);

// ───────────── Posting accounts (ADR 0058) ─────────────

/**
 * Who joined a group and posts in it: a Facebook Page, a Facebook personal profile or a LinkedIn
 * personal profile. No password or session cookie is ever stored; neither platform has an API
 * that lists or posts to groups, so these only say who posts and count limits per account.
 */
export const GROUP_IDENTITY_KINDS = [
  'facebook_page',
  'facebook_profile',
  'linkedin_profile',
] as const;
export type GroupIdentityKind = (typeof GROUP_IDENTITY_KINDS)[number];
export const identityGroupKind = (k: GroupIdentityKind): GroupKind =>
  k === 'linkedin_profile' ? 'linkedin_group' : 'facebook_group';

/**
 * What each source can do (checked 2026-12-15): no official API lists the groups an account has
 * joined, so groups come from the account owner's own data export, a CSV file, pasted addresses
 * or one at a time. `exportName` is the platform's own name for the export.
 */
export const GROUP_SOURCE_SUPPORT: Record<
  GroupIdentityKind,
  { apiFetch: false; exportName: string; csv: true; addresses: true; manual: true }
> = {
  facebook_page: {
    apiFetch: false,
    exportName: 'Facebook: Download your information',
    csv: true,
    addresses: true,
    manual: true,
  },
  facebook_profile: {
    apiFetch: false,
    exportName: 'Facebook: Download your information',
    csv: true,
    addresses: true,
    manual: true,
  },
  linkedin_profile: {
    apiFetch: false,
    exportName: 'LinkedIn: Get a copy of your data',
    csv: true,
    addresses: true,
    manual: true,
  },
};

const httpsAddress = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^https:\/\/[^\s]+$/i.test(v), 'Use a full https:// address.');

export const groupIdentityInputSchema = z
  .object({
    kind: z.enum(GROUP_IDENTITY_KINDS),
    name: z.string().trim().min(1, 'Give the account a name.').max(120),
    /** The connected Facebook Page in Settings → Social media (Facebook Page sources only). */
    accountId: z.uuid().nullable().default(null),
    profileUrl: httpsAddress.nullable().default(null),
    enabled: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.accountId && v.kind !== 'facebook_page')
      ctx.addIssue({
        code: 'custom',
        path: ['accountId'],
        message: 'Only a Facebook Page source can be linked to a connected Page.',
      });
  });
export type GroupIdentityInput = z.input<typeof groupIdentityInputSchema>;

export interface GroupIdentityView {
  id: string;
  kind: GroupIdentityKind;
  name: string;
  accountId: string | null;
  accountName: string | null;
  profileUrl: string | null;
  enabled: boolean;
  /** Groups in the library this account is a member of. */
  groups: number;
  lastSyncAt: string | null;
  lastSyncCount: number | null;
  /** Group posts by this account: done in the last 24 hours, and planned. */
  postedLast24h: number;
  planned: number;
}

/**
 * Facebook's "Download your information" JSON writes UTF-8 text as one \u00XX escape per byte, so
 * Arabic and other non-Latin names arrive garbled ("Ø§Ù"). Such text is re-read as UTF-8; text
 * that is not of that shape is returned unchanged.
 */
export function fixFacebookText(v: string): string {
  // eslint-disable-next-line no-control-regex
  if (!/[\u0080-\u00ff]/.test(v) || /[^\u0000-\u00ff]/.test(v)) return v;
  try {
    const bytes = Uint8Array.from(v, (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return v;
  }
}

/** "Dubai Tours." and "Dubai Tours" are the same group name (direction marks and a final dot aside). */
export function groupNameKey(n: string): string {
  return n
    .replace(/[\u200e\u200f\u202a-\u202e]/g, '')
    .replace(/[.\s]+$/, '')
    .trim()
    .toLowerCase();
}

/** "You became a member of X.", "… posted in X.", "… created the group X." → X. */
function titleGroup(title: string): string | null {
  const m =
    /\b(?:joined|became a member of|are now a member of|were added to|posted in|created the group)\s+(?:the group\s+)?(.+?)\.?$/i.exec(
      title.trim(),
    );
  const name = m?.[1]?.trim();
  return name && !/^(a|the) group$/i.test(name) ? name : null;
}

/** "You stopped being a member of X." and similar: the account left X. */
function leftGroup(title: string): string | null {
  const m =
    /\b(?:stopped being a member of|left the group|left|were removed from)\s+(.+?)\.?$/i.exec(
      title.trim(),
    );
  return m?.[1]?.trim() ?? null;
}

/**
 * Group addresses (and names) found in a file: a platform data export (JSON or HTML), a CSV file
 * or any text. Only addresses actually in the file are returned; names found without an address
 * are listed separately so a person can add them, never guessed (ADR 0058).
 *
 * Facebook "Download your information" (`this_profile's_activity_across_facebook/groups/`, checked
 * on a real export 2026-12-15): `group_membership_activity.json` lists joined groups by name
 * (`groups_joined_v2: [{ title, data: [{ name }] }]`, leaving ones dropped);
 * `your_groups.json` is the profile's own groups as `label_values` (`Name`); `posts_in_groups.json`
 * names groups in titles ("… posted in X."); `your_pending_group_posts.json`,
 * `your_admin_actions.json` and the moderation file hold post links (`URL`) next to a `Group`
 * entry with the group's `Name`. Text is re-read as UTF-8 (see `fixFacebookText`).
 */
export function extractGroupLinks(
  textIn: string,
  opts: { fileName?: string } = {},
): {
  found: { url: string; name: string | null }[];
  withoutAddress: string[];
  /**
   * Why nothing could be read, for a clear message: `invalid_json` (the file looks like JSON but
   * does not parse; `detail` says where) or `no_groups` (readable, but no group name, link or id).
   */
  problem: 'invalid_json' | 'no_groups' | null;
  detail: string | null;
} {
  const found = new Map<string, { url: string; name: string | null }>();
  /** Group name → time of its latest membership event (joined or seen), or -1 once left. */
  const named = new Map<string, { name: string; at: number; left: boolean }>();
  const nameKey = groupNameKey;
  const URL_RE =
    /https?:\/\/(?:www\.|m\.|web\.|mbasic\.|business\.)?(?:facebook\.com|fb\.com|linkedin\.com)\/groups\/[^\s"'<>,;)\]}]+/gi;
  const isUrl = (c: string) => new RegExp(URL_RE.source, 'i').test(c) || /^https?:/i.test(c);
  const clean = (n: string | null | undefined) =>
    n ? fixFacebookText(n).replace(/\s+/g, ' ').trim().slice(0, 160) || null : null;
  const add = (url: string, name: string | null) => {
    const k = groupUrlKey(url.replace(/&amp;/g, '&'));
    if (!k) return;
    const c = clean(name);
    const had = found.get(k.key);
    if (!had) found.set(k.key, { url: k.url, name: c });
    else if (!had.name && c) had.name = c;
  };
  /** Invitations someone sent this account: it is not a member of those groups. */
  const invitedOnly = /invites_you.?ve_received/i.test(opts.fileName ?? '');
  const seen = (name: string | null | undefined, at: number, left = false) => {
    const c = clean(name);
    if (!c || invitedOnly) return;
    const key = nameKey(c);
    const had = named.get(key);
    if (!had || at >= had.at) named.set(key, { name: had?.name ?? c, at, left });
  };
  let json: unknown = undefined;
  let jsonError: string | null = null;
  const trimmed = textIn.trim().replace(/^\uFEFF/, '');
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      json = JSON.parse(trimmed);
    } catch (e) {
      json = undefined;
      jsonError = e instanceof Error ? e.message : 'JSON could not be read';
    }
  } else if (/\.json$/i.test(opts.fileName ?? '') && trimmed) {
    jsonError = 'The file does not start with { or [';
  }
  if (json !== undefined) {
    const isObj = (x: unknown): x is Record<string, unknown> =>
      !!x && typeof x === 'object' && !Array.isArray(x);
    const text = (x: unknown) => (typeof x === 'string' ? x : '');
    /** The `Name` value inside a `{ title: 'Group', dict: […] }` entry. */
    const nameInside = (v: unknown): string | null => {
      if (Array.isArray(v)) {
        for (const x of v) {
          const n = nameInside(x);
          if (n) return n;
        }
        return null;
      }
      if (!isObj(v)) return null;
      if (text(v.label).toLowerCase() === 'name' && text(v.value)) return text(v.value);
      return nameInside(v.dict);
    };
    const groupTitle = (x: unknown) => isObj(x) && text(x.title).toLowerCase() === 'group';
    const ownGroupsFile = /your_groups/i.test(opts.fileName ?? '');
    const walk = (v: unknown, path: string, group: string | null, at: number, top: boolean) => {
      if (Array.isArray(v)) {
        // A `Group` entry names the group of the links beside it.
        const sibling: unknown = (v as unknown[]).find(groupTitle);
        const g = sibling ? nameInside(sibling) : null;
        if (g) seen(g, at);
        for (const x of v as unknown[]) if (!groupTitle(x)) walk(x, path, g ?? group, at, top);
        return;
      }
      if (!isObj(v)) {
        for (const u of text(v).match(URL_RE) ?? []) add(u, group);
        return;
      }
      const when = typeof v.timestamp === 'number' ? v.timestamp : at;
      const title = text(v.title);
      // Older shape: { title: 'You became a member of X.', data: [{ name: 'X' }] }.
      const dataName = Array.isArray(v.data)
        ? v.data.map((d) => (isObj(d) ? text(d.name) : '')).find(Boolean)
        : undefined;
      const gone = title ? leftGroup(title) : null;
      if (gone) seen(gone, when, true);
      else if (dataName && /group/i.test(path) && !/attachments|media|comments/i.test(path))
        seen(dataName, when);
      else if (title) {
        const t = titleGroup(title);
        if (t) seen(t, when);
      }
      // A group's own record: { label_values: [{ label: 'Name', value: 'X' }] } in your_groups.json.
      if (top && ownGroupsFile && Array.isArray(v.label_values)) {
        const n = (v.label_values as unknown[]).find(
          (l) => isObj(l) && text(l.label).toLowerCase() === 'name',
        );
        if (isObj(n)) seen(text(n.value), when);
      }
      // Plain { name, url } objects (CSV-like JSON from other tools).
      const plain = text(v.name) || text(v.group_name) || text(v.groupName) || text(v.groupname);
      // A group's numeric id without its address: Facebook's address is /groups/<id>.
      const inGroups = /group/i.test(`${opts.fileName ?? ''} ${path}`);
      const idValue: unknown =
        v.group_id ?? v.groupId ?? v.group_fbid ?? (inGroups && plain ? v.id : undefined);
      const gid = typeof idValue === 'number' ? String(idValue) : text(idValue);
      const oneUrl = new RegExp(URL_RE.source, 'i');
      const ownUrl = Object.values(v).some((x) => typeof x === 'string' && oneUrl.test(x));
      if (/^\d{5,25}$/.test(gid) && !ownUrl && !/linkedin/i.test(JSON.stringify(v).slice(0, 2000)))
        add(`https://www.facebook.com/groups/${gid}`, group ?? (plain || null));
      else if (plain && inGroups && !ownUrl && !dataName && !title) seen(plain, when);
      for (const [k, x] of Object.entries(v)) {
        if (k === 'label' || k === 'title' || k === 'description') continue;
        if (typeof x === 'string') {
          // Post and group descriptions can quote other groups' links: only the entry's own link counts.
          if (
            k === 'post' ||
            (k === 'value' && ['message', 'description'].includes(text(v.label).toLowerCase()))
          )
            continue;
          for (const u of x.match(URL_RE) ?? []) add(u, group ?? (plain || null));
        } else if (x && typeof x === 'object') walk(x, `${path}/${k}`, group, when, false);
      }
    };
    walk(json, '', null, 0, true);
  } else {
    // HTML anchors keep the link text as the name.
    for (const m of textIn.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi))
      add(m[1] ?? '', (m[2] ?? '').replace(/<[^>]+>/g, ''));
    const lines = textIn.split(/\r?\n/);
    const header = (lines[0] ?? '')
      .toLowerCase()
      .split(/[,;\t]/)
      .map((h) => h.trim().replace(/^"|"$/g, ''));
    const nameCol = header.findIndex((h) => ['name', 'group name', 'group', 'title'].includes(h));
    for (const line of lines) {
      const urls = line.match(URL_RE) ?? [];
      if (!urls.length) continue;
      const cells = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ''));
      const name =
        nameCol >= 0 ? (cells[nameCol] ?? null) : (cells.find((c) => c && !isUrl(c)) ?? null);
      for (const u of urls) add(u, name);
    }
  }
  const left = new Set([...named].filter(([, x]) => x.left).map(([k]) => k));
  const list = [...found.values()].filter((f) => !f.name || !left.has(nameKey(f.name)));
  const foundNames = new Set(list.flatMap((f) => (f.name ? [nameKey(f.name)] : [])));
  const withoutAddress = [...named]
    .filter(([k, x]) => !x.left && !foundNames.has(k))
    .map(([, x]) => x.name)
    .slice(0, 2000);
  const empty = !list.length && !withoutAddress.length;
  return {
    found: list,
    withoutAddress,
    problem: empty ? (jsonError ? 'invalid_json' : 'no_groups') : null,
    detail: empty ? jsonError : null,
  };
}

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
    /** Posting accounts that joined this group (ADR 0058). */
    identityIds: z.array(z.uuid()).max(10).default([]),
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
  text: z.string().max(300_000),
  /** The posting account these groups were joined with (ADR 0058). */
  identityId: z.uuid().nullable().default(null),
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
  /** A posting account's id, or 'none' for groups not linked to any account. */
  identityId: z.union([z.uuid(), z.literal('none')]).optional(),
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
  identityIds: string[];
  categorizedAt: string | null;
  /** Publishing in this group is paused (moderator rejection) until someone resumes it. */
  held: boolean;
  stats: GroupStats;
  createdAt: string;
  updatedAt: string;
}

export interface GroupBulkResult {
  added: number;
  /** Already in the library, now also linked to the importing account (ADR 0058). */
  linked: number;
  /** Saved by name only before; the file brought their real address (ADR 0061). */
  updated: number;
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
    /** Facebook group posts per rolling 24 hours, per posting account (ADR 0058). */
    maxPer24h: z.number().int().min(1).max(500),
    /** LinkedIn group posts per rolling 24 hours, per posting account; null: same as Facebook. */
    maxPer24hLinkedin: z.number().int().min(1).max(500).nullable().default(null),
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
  /**
   * "Enforce Daily Group Posting Limit" (ADR 0058, on by default). Off: the 24-hour maximums are
   * not applied; pauses, group rules, each group's frequency, the gap between posts, batches,
   * the campaign maximum and the duplicate window still are.
   */
  enforceDailyLimit: z.boolean().default(true),
  /** The business's own group categories, used by the AI when sorting groups. */
  categories: z.array(z.string().trim().min(1).max(60)).max(100).default([]),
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
  countries: string[];
  /** The posting account that will post it (ADR 0058), null when none is linked. */
  identityId: string | null;
  identityName: string | null;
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
  planned: {
    destinationId: string;
    name: string;
    kind: GroupKind;
    dueAt: string;
    score: number;
    /** The posting account that posts it (ADR 0058). */
    identityName: string | null;
  }[];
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

/**
 * Pauses the CRM lifts by itself after a wait (ADR 0074): the platform only asked for a break, or
 * several posts failed in a row. The wait doubles each time it happens again within a day.
 */
export const SELF_LIFTING_HOLDS: readonly HoldKind[] = ['rate_limit', 'failures'];
/** Pauses that end when the account is connected again; posts planned meanwhile wait. */
export const RECONNECT_HOLDS: readonly HoldKind[] = ['token_expired', 'permission'];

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
  /** When publishing is tried again by itself; null: a person must resume it. */
  retryAt: string | null;
  /** Posts waiting for this pause to end, and those left out because of it. */
  waiting: number;
  skipped: number;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolveNote: string | null;
}

export const holdResolveSchema = z.object({
  note: z.string().trim().min(3, 'Say what was checked.').max(500),
  /** The person checked on the platform that the account (or group) can post again. */
  confirmed: z.literal(true, { message: 'Confirm that you checked the account on the platform.' }),
  /**
   * What happens to posts whose time passed during the pause (ADR 0074): `skip` leaves them out,
   * `send` sends them now, one after another with the usual gap between posts.
   */
  waiting: z.enum(['skip', 'send']).default('skip'),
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
  /** "Enforce Daily Group Posting Limit" (ADR 0058). */
  enforceDailyLimit: boolean;
  /** Posting accounts by source, with their own 24-hour counters (ADR 0058). */
  sources: GroupSourceCapacity[];
  /** Groups not linked to any posting account, per platform. */
  unlinked: Record<GroupKind, number>;
  sourceTotals: Record<GroupIdentityKind, { accounts: number; groups: number }>;
  /** Active groups per category (a group with several categories counts in each). */
  byCategory: { category: string; groups: number }[];
  /** Active campaigns whose groups the AI chooses on each run. */
  aiCampaigns: number;
}

export interface GroupSourceCapacity {
  identityId: string;
  kind: GroupIdentityKind;
  name: string;
  enabled: boolean;
  groups: number;
  /** null: no limit set, or the daily limit is not enforced. */
  limit: number | null;
  usedLast24h: number;
  /** Pending or held, due in the next 24 hours. */
  plannedNext24h: number;
  remainingNext24h: number | null;
  /** The earliest time a new group post fits this account's limits; null when none are set. */
  nextAvailableAt: string | null;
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
