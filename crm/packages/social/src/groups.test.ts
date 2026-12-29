import { groupUrlKey, GROUP_REF_PATTERN, groupLimitsSchema } from '@flydesk/shared';
import { describe, expect, it } from 'vitest';
import {
  type ContentProfile,
  distribute,
  geographyScore,
  historyScore,
  keywordMatch,
  languageScore,
  newRefCode,
  trackedLink,
  weightedScore,
} from './groups.js';
import { paceScope, selectForRun, type RankedGroup } from './group-engine.js';
import { holdKindForError } from './failures.js';
import { SocialApiError } from './http.js';

const MIN = 60_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 15, 6, 0);

const limits = {
  maxPer24h: 5,
  maxPerBatch: 2,
  minIntervalMinutes: 10,
  batchGapMinutes: 60,
  maxPerCampaign: 100,
};
const items = (n: number, scope = 'facebook_group') =>
  Array.from({ length: n }, (_, i) => ({ id: `g${String(i)}`, scope }));

describe('group addresses', () => {
  it('reduces Facebook and LinkedIn group links to one key, whatever the host form', () => {
    expect(groupUrlKey('https://m.facebook.com/groups/UAEBusiness/?ref=share')).toEqual({
      kind: 'facebook_group',
      key: 'fb:uaebusiness',
      url: 'https://www.facebook.com/groups/uaebusiness',
    });
    expect(groupUrlKey('https://www.facebook.com/groups/uaebusiness/posts/123')?.key).toBe(
      'fb:uaebusiness',
    );
    expect(groupUrlKey('https://www.linkedin.com/groups/8765432/')?.key).toBe('li:8765432');
    expect(groupUrlKey('https://www.facebook.com/somepage')).toBeNull();
    expect(groupUrlKey('not a link')).toBeNull();
  });
});

describe('relevance', () => {
  const lpg: ContentProfile = {
    title: 'LPG plant for sale in UAE',
    caption: 'Fully licensed LPG bottling plant, ready for investors.',
    hashtags: '#oilandgas #industrial',
    category: 'Oil and gas',
    campaign: null,
    brand: null,
    targetCountries: ['AE'],
    languages: ['en'],
    audience: 'Investors and industrial buyers',
    products: 'LPG plant, industrial investment',
    objective: null,
    keywords: null,
  };
  it('matches topic words for industry groups and not for unrelated ones', () => {
    const oil = keywordMatch(lpg, {
      name: 'Oil and Gas Business UAE',
      categories: ['Oil and gas', 'Industrial investment'],
      audience: 'Industrial investors',
      notes: null,
      countries: ['AE'],
      languages: ['en'],
      activity: 'high',
    });
    const jobs = keywordMatch(lpg, {
      name: 'Dubai Nanny Jobs',
      categories: ['Domestic jobs'],
      audience: 'Job seekers',
      notes: null,
      countries: ['AE'],
      languages: ['en'],
      activity: 'high',
    });
    expect(oil.category).toBeGreaterThanOrEqual(75);
    expect(jobs.category).toBe(0);
  });
  it('scores geography with regions and unknowns', () => {
    expect(geographyScore(['AE'], ['GCC'])).toBe(100);
    expect(geographyScore(['AE'], ['IN'])).toBe(0);
    expect(geographyScore(['AE'], ['WW'])).toBe(70);
    expect(geographyScore([], ['IN'])).toBe(50);
    expect(languageScore(['ar'], ['en', 'ar'])).toBe(100);
    expect(languageScore(['ar'], ['en'])).toBe(0);
  });
  it('rewards leads and punishes rejections, neutral without history', () => {
    expect(historyScore({ published: 0, rejected: 0, leads: 0 })).toBe(50);
    expect(historyScore({ published: 4, rejected: 0, leads: 2 })).toBe(100);
    expect(historyScore({ published: 1, rejected: 3, leads: 0 })).toBe(0);
  });
  it('weighs the parts into 0–100', () => {
    const all = (v: number) => ({
      category: v,
      audience: v,
      geography: v,
      language: v,
      activity: v,
      history: v,
    });
    expect(weightedScore(all(100))).toBe(100);
    expect(weightedScore(all(0))).toBe(0);
    expect(weightedScore({ ...all(0), category: 100 })).toBe(35);
  });
  it('keeps only eligible groups at or above the minimum in AI mode', () => {
    const g = (id: string, score: number, eligible = true) =>
      ({
        destinationId: id,
        score,
        eligible,
        exclusion: eligible ? null : 'Blacklisted.',
      }) as RankedGroup;
    const r = selectForRun(
      [g('a', 90), g('b', 40), g('c', 95, false)],
      { mode: 'ai' } as never,
      60,
    );
    expect(r.keep.map((x) => x.destinationId)).toEqual(['a']);
    expect(r.dropped.map((x) => x.reason)).toEqual([
      'Relevance is 40, below the minimum of 60.',
      'Blacklisted.',
    ]);
    expect(selectForRun([g('b', 40)], { mode: 'manual' } as never, 60).keep).toHaveLength(1);
  });
});

describe('pacing', () => {
  it('spaces posts, pauses after each batch and respects the rolling 24 hours', () => {
    const r = distribute(items(7), T0, limits, new Map());
    const at = r.planned.map((p) => (p.at - T0) / MIN);
    // Batch of 2 ten minutes apart, then 60 minutes after the batch's last post.
    expect(at.slice(0, 5)).toEqual([0, 10, 70, 80, 140]);
    // The sixth post waits until the first one leaves the 24-hour window.
    expect(r.planned[5]?.at).toBeGreaterThanOrEqual(T0 + DAY);
    expect(r.dropped).toEqual([]);
    // Every rolling 24 hours holds at most 5.
    const times = r.planned.map((p) => p.at);
    for (const w of times)
      expect(times.filter((x) => x >= w && x < w + DAY).length).toBeLessThanOrEqual(5);
  });

  it('counts publications already planned on the same platform only', () => {
    const existing = new Map([['facebook_group', [T0, T0 + 10 * MIN, T0 + 70 * MIN]]]);
    const fb = distribute(items(3), T0, limits, existing);
    expect(fb.planned[0]?.at).toBe(T0 + 80 * MIN);
    const li = distribute(items(1, 'linkedin_group'), T0, limits, existing);
    expect(li.planned[0]?.at).toBe(T0);
  });

  it("drops groups beyond the campaign's maximum and keeps each group's own frequency", () => {
    const r = distribute(
      [{ id: 'late', scope: 'facebook_group', notBefore: T0 + 3 * DAY }, ...items(3)],
      T0,
      { ...limits, maxPerCampaign: 2 },
      new Map(),
    );
    expect(r.planned.map((p) => p.id)).toEqual(['late', 'g0']);
    expect(r.planned[0]?.at).toBe(T0 + 3 * DAY);
    expect(r.dropped.map((d) => d.id)).toEqual(['g1', 'g2']);
  });

  it('drops what does not fit within the horizon', () => {
    const r = distribute(items(3), T0, { ...limits, maxPer24h: 1, maxPerBatch: 1 }, new Map(), 1);
    expect(r.planned).toHaveLength(1);
    expect(r.dropped).toHaveLength(2);
  });

  it('counts each posting account separately and lets an item carry its own 24-hour maximum (ADR 0058)', () => {
    const page = paceScope('facebook_group', 'page-1');
    const profile = paceScope('facebook_group', 'profile-1');
    expect(page).not.toBe(profile);
    expect(paceScope('facebook_group', null)).toBe('facebook_group:-');
    const existing = new Map([[page, [T0, T0 + 10 * MIN]]]);
    // The Page's batch is full; the profile posts at once.
    const r = distribute(
      [
        { id: 'p', scope: page },
        { id: 'q', scope: profile },
      ],
      T0,
      limits,
      existing,
    );
    expect(r.planned.find((x) => x.id === 'q')?.at).toBe(T0);
    expect(r.planned.find((x) => x.id === 'p')?.at).toBe(T0 + 70 * MIN);
    // One post per 24 hours for this item's scope, whatever the shared maximum says.
    const one = distribute(
      [
        { id: 'a', scope: profile, max24h: 1 },
        { id: 'b', scope: profile, max24h: 1 },
      ],
      T0,
      limits,
      new Map(),
    );
    expect((one.planned[1]?.at ?? 0) - (one.planned[0]?.at ?? 0)).toBeGreaterThanOrEqual(DAY);
  });

  it('refuses limits where a batch pause is shorter than the gap between posts', () => {
    const bad = groupLimitsSchema.safeParse({
      maxPer24h: 5,
      maxPerCampaign: 10,
      maxPerBatch: 2,
      minIntervalMinutes: 30,
      batchGapMinutes: 20,
      minDaysPerGroup: 7,
      duplicateWindowDays: 30,
    });
    expect(bad.success).toBe(false);
  });
});

describe('reference codes', () => {
  it('makes codes the lead matcher recognises and adds them to links', () => {
    const ref = newRefCode();
    expect(GROUP_REF_PATTERN.exec(`Hello (Ref ${ref})`)?.[0]).toBe(ref);
    expect(trackedLink('https://wa.me/971500000000?text=Hi', 'facebook_group', ref)).toBe(
      `https://wa.me/971500000000?text=Hi+%28Ref+${ref}%29`,
    );
    const site = new URL(trackedLink('https://example.com/lpg?x=1', 'linkedin_group', ref));
    expect(site.searchParams.get('utm_source')).toBe('linkedin_group');
    expect(site.searchParams.get('utm_campaign')).toBe(ref);
    expect(site.searchParams.get('x')).toBe('1');
  });
});

describe('account protection', () => {
  const meta = (code: number, status = 400) =>
    new SocialApiError('x', status, false, { code, subcode: null, type: null, fbtraceId: null });
  it('pauses on expired sign-ins, permissions, spam blocks and rate limits only', () => {
    expect(holdKindForError(new SocialApiError('x', 401, true))).toBe('token_expired');
    expect(holdKindForError(meta(368))).toBe('spam');
    expect(holdKindForError(meta(200))).toBe('permission');
    expect(holdKindForError(meta(4))).toBe('rate_limit');
    expect(holdKindForError(new SocialApiError('Too many', 429))).toBe('rate_limit');
    expect(holdKindForError(new SocialApiError('duplicate content', 403))).toBe('spam');
    expect(holdKindForError(new SocialApiError('Server error', 500))).toBeNull();
    expect(holdKindForError(new Error('boom'))).toBeNull();
  });
});
