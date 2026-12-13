import { emptyFacts } from '@flydesk/shared';
import { describe, expect, it } from 'vitest';
import { type Candidate, chooseMember, type PoolState, skillFilter } from './distribution.js';

const members = ['a', 'b', 'c'].map((userId) => ({ userId }));
const cand = (userId: string, i: number, openLeads = 0, weight = 1): Candidate => ({
  userId,
  order: i,
  openLeads,
  weight,
});

describe('lead distribution (ADR 0052)', () => {
  it('round robin shares in turn and skips people who are away', () => {
    let state: PoolState = {};
    const picks: string[] = [];
    const eligible = [cand('a', 0), cand('b', 1), cand('c', 2)];
    for (let i = 0; i < 4; i++) {
      const r = chooseMember('round_robin', members, eligible, state);
      picks.push(r?.userId ?? '');
      state = r?.state ?? state;
    }
    expect(picks).toEqual(['a', 'b', 'c', 'a']);
    const r = chooseMember('round_robin', members, [cand('a', 0), cand('c', 2)], { last: 'a' });
    expect(r?.userId).toBe('c');
  });

  it('weighted round robin follows the weights without bursts', () => {
    let state: PoolState = {};
    const picks: string[] = [];
    const eligible = [cand('a', 0, 0, 3), cand('b', 1, 0, 1)];
    for (let i = 0; i < 8; i++) {
      const r = chooseMember('weighted_round_robin', members, eligible, state);
      picks.push(r?.userId ?? '');
      state = r?.state ?? state;
    }
    expect(picks.filter((p) => p === 'a')).toHaveLength(6);
    expect(picks.filter((p) => p === 'b')).toHaveLength(2);
    expect(picks.slice(0, 4).filter((p) => p === 'b')).toHaveLength(1);
  });

  it('least workload picks the fewest open leads, then the team order', () => {
    const r = chooseMember(
      'least_workload',
      members,
      [cand('a', 0, 5), cand('b', 1, 2), cand('c', 2, 2)],
      {},
    );
    expect(r?.userId).toBe('b');
  });

  it('direct gives everything to the first available person', () => {
    expect(chooseMember('direct', members, [cand('b', 1), cand('c', 2)], {})?.userId).toBe('b');
  });

  it('returns nobody when nobody is eligible', () => {
    expect(chooseMember('round_robin', members, [], {})).toBeNull();
  });

  it('skill based keeps the best fit, or everyone when nobody fits', () => {
    const team = [
      { userId: 'a', weight: 1, capacity: null, languages: ['ar'], countries: [], services: [] },
      {
        userId: 'b',
        weight: 1,
        capacity: null,
        languages: ['hi'],
        countries: ['IN'],
        services: [],
      },
    ];
    expect(
      skillFilter(team, { ...emptyFacts('whatsapp'), language: 'hi', country: 'IN' }).map(
        (m) => m.userId,
      ),
    ).toEqual(['b']);
    expect(
      skillFilter(team, { ...emptyFacts('whatsapp'), language: 'fr' }).map((m) => m.userId),
    ).toEqual(['a', 'b']);
  });
});
