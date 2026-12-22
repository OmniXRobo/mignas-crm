import { describe, expect, it } from 'vitest';
import { ALL_PERMISSION_KEYS } from '../rbac/catalog.js';
import { scopeFilter, type StaffPrincipal } from '../rbac/engine.js';
import { buildDefaultRoles } from '../rbac/roles.js';
import {
  nextPlanSlot,
  OAUTH_PLATFORMS,
  PUBLISH_PLATFORMS,
  SOCIAL_PLATFORM_INFO,
  SOCIAL_PLATFORMS,
  socialPlanInputSchema,
} from './social.js';

const roles = buildDefaultRoles(ALL_PERMISSION_KEYS);
function principal(key: string): StaffPrincipal {
  const r = roles.find((x) => x.key === key);
  if (!r) throw new Error(key);
  return {
    kind: 'staff',
    userId: `u-${key}`,
    organizationId: 'o',
    branchId: 'b',
    departmentIds: [],
    teamIds: [],
    grants: r.grants,
  };
}

describe('social platforms', () => {
  it('describes every platform', () => {
    for (const p of SOCIAL_PLATFORMS) expect(SOCIAL_PLATFORM_INFO[p].label).toBeTruthy();
  });

  it('never claims Snapchat works before its approval', () => {
    const i = SOCIAL_PLATFORM_INFO.snapchat;
    expect([i.connect, i.dms, i.comments, i.publish]).toEqual(['unavailable', false, false, false]);
  });

  it('publishes to TikTok and Pinterest through Buffer, without their messages or comments', () => {
    for (const p of ['tiktok', 'pinterest'] as const) {
      const i = SOCIAL_PLATFORM_INFO[p];
      expect([i.connect, i.dms, i.comments, i.publish]).toEqual(['buffer', false, false, true]);
    }
  });

  it('does not publish picture posts to YouTube, nor offer DMs on LinkedIn or YouTube', () => {
    expect(PUBLISH_PLATFORMS).not.toContain('youtube');
    expect(SOCIAL_PLATFORM_INFO.youtube.publishVideo).toBe(true);
    expect(SOCIAL_PLATFORM_INFO.linkedin.dms).toBe(false);
    expect(SOCIAL_PLATFORM_INFO.youtube.dms).toBe(false);
    expect(OAUTH_PLATFORMS).toEqual(['youtube', 'linkedin', 'x']);
  });
});

describe('social permissions', () => {
  it('lets staff open only threads given to them', () => {
    expect(scopeFilter(principal('staff'), 'social_inbox.read')?.kind).toBe('own');
    expect(scopeFilter(principal('staff'), 'social_inbox.assign')).toBeNull();
    expect(scopeFilter(principal('staff'), 'social_post.approve')).toBeNull();
  });

  it('gives the Social Media Manager the inbox, posts and accounts', () => {
    const p = principal('social_manager');
    for (const k of [
      'social_inbox.read',
      'social_inbox.reply',
      'social_inbox.assign',
      'social_account.manage',
      'social_post.create',
      'social_post.approve',
    ] as const)
      expect(scopeFilter(p, k)?.kind, k).toBe('all');
    expect(scopeFilter(p, 'user.invite')).toBeNull();
  });

  it('lets Admins approve posts and connect accounts', () => {
    expect(scopeFilter(principal('admin'), 'social_post.approve')?.kind).toBe('all');
    expect(scopeFilter(principal('admin'), 'social_account.manage')?.kind).toBe('all');
  });
});

describe('nextPlanSlot', () => {
  const plan = { weekdays: [1, 3], timeOfDay: '10:00', timeZone: 'Asia/Dubai' };

  it('finds the next Monday or Wednesday at 10:00 Dubai time', () => {
    // Sunday 2026-12-06 12:00 UTC → Monday 2026-12-07 10:00 Dubai (06:00 UTC).
    expect(nextPlanSlot(plan, new Date('2026-12-06T12:00:00Z'))?.toISOString()).toBe(
      '2026-12-07T06:00:00.000Z',
    );
  });

  it('skips today once the time has passed, and is strictly after', () => {
    const slot = new Date('2026-12-07T06:00:00Z');
    expect(nextPlanSlot(plan, slot)?.toISOString()).toBe('2026-12-09T06:00:00.000Z');
  });

  it('uses the plan zone across a DST change', () => {
    const london = { weekdays: [0], timeOfDay: '09:00', timeZone: 'Europe/London' };
    expect(nextPlanSlot(london, new Date('2026-03-28T12:00:00Z'))?.toISOString()).toBe(
      '2026-03-29T08:00:00.000Z',
    );
  });

  it('validates plans', () => {
    const bad = socialPlanInputSchema.safeParse({
      name: 'x',
      weekdays: [],
      timeOfDay: '25:00',
      timeZone: 'Nowhere/City',
      accountIds: [],
      topics: [],
    });
    expect(bad.success).toBe(false);
    const ok = socialPlanInputSchema.parse({
      name: 'Weekly',
      weekdays: [3, 1, 3],
      timeOfDay: '09:30',
      timeZone: 'Asia/Dubai',
      accountIds: ['0190a5d2-7c4e-7b1a-9b3c-1234567890ab'],
      topics: ['Businesses for sale this week'],
    });
    expect(ok.weekdays).toEqual([1, 3]);
  });
});
