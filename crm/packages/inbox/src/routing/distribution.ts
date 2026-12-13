import {
  type DistributionMethod,
  type LeadFacts,
  normalizeText,
  type PoolMember,
  poolMemberSchema,
  zonedParts,
} from '@flydesk/shared';
import { z } from 'zod';
import type { Tx } from '../whatsapp/contacts.js';

/**
 * Who in an assignment team gets the next lead (ADR 0052). The choice itself is a pure function
 * (`chooseMember`) over the eligible people and the team's saved position; `pickFromPool` reads
 * who is eligible and saves the new position under a row lock, so leads arriving at the same
 * moment are shared exactly in turn.
 */

const FOUNDER_LEVEL = 0;

export interface Candidate {
  userId: string;
  weight: number;
  openLeads: number;
  /** Position in the team's list (ties keep the order the admin chose). */
  order: number;
}

export interface PoolState {
  /** Round robin: the last person given a lead. */
  last?: string | null;
  /** Weighted round robin (smooth): each person's current weight. */
  cw?: Record<string, number>;
}

/** The person for this lead and the team's new position. Null when nobody is eligible. */
export function chooseMember(
  method: DistributionMethod,
  members: readonly { userId: string }[],
  eligible: readonly Candidate[],
  state: PoolState,
): { userId: string; state: PoolState } | null {
  if (!eligible.length) return null;
  const byOrder = [...eligible].sort((a, b) => a.order - b.order);
  switch (method) {
    case 'direct': {
      const pick = byOrder[0];
      return pick ? { userId: pick.userId, state } : null;
    }
    case 'round_robin': {
      // The next eligible person after the last one, in the team's order.
      const ids = members.map((m) => m.userId);
      const lastIdx = state.last ? ids.indexOf(state.last) : -1;
      const ok = new Set(eligible.map((c) => c.userId));
      for (let i = 1; i <= ids.length; i++) {
        const id = ids[(lastIdx + i + ids.length) % ids.length];
        if (id && ok.has(id)) return { userId: id, state: { ...state, last: id } };
      }
      return null;
    }
    case 'weighted_round_robin': {
      // Smooth weighted round robin: shares follow the weights without bursts.
      const cw = { ...(state.cw ?? {}) };
      let total = 0;
      let best: Candidate | null = null;
      for (const c of byOrder) {
        cw[c.userId] = (cw[c.userId] ?? 0) + c.weight;
        total += c.weight;
        if (!best || (cw[c.userId] ?? 0) > (cw[best.userId] ?? 0)) best = c;
      }
      if (!best) return null;
      cw[best.userId] = (cw[best.userId] ?? 0) - total;
      return { userId: best.userId, state: { ...state, cw, last: best.userId } };
    }
    case 'least_workload':
    case 'skill_based': {
      const pick = [...byOrder].sort((a, b) => a.openLeads - b.openLeads || a.order - b.order)[0];
      return pick ? { userId: pick.userId, state: { ...state, last: pick.userId } } : null;
    }
  }
}

/** Members whose skills fit the lead; everyone when nobody lists a fitting skill. */
export function skillFilter(members: PoolMember[], facts: LeadFacts): PoolMember[] {
  const lang = facts.language ? normalizeText(facts.language) : null;
  const country = facts.country?.toUpperCase() ?? null;
  const service = facts.service ? normalizeText(facts.service) : null;
  const fits = (m: PoolMember) => {
    let score = 0;
    if (lang && m.languages.some((l) => normalizeText(l) === lang)) score++;
    if (country && m.countries.some((c) => c.toUpperCase() === country)) score++;
    if (service && m.services.some((s) => service.includes(normalizeText(s)))) score++;
    return score;
  };
  const scored = members.map((m) => ({ m, score: fits(m) }));
  const top = Math.max(0, ...scored.map((s) => s.score));
  return top > 0 ? scored.filter((s) => s.score === top).map((s) => s.m) : members;
}

/** Local date (UTC midnight of it) of an instant in a zone, as `leave_days.day` stores it. */
export function localDate(at: Date, timeZone: string): Date {
  const p = zonedParts(at, timeZone);
  return new Date(Date.UTC(p.year, p.month - 1, p.day));
}

export interface Availability {
  active: Set<string>;
  onLeave: Set<string>;
  signedIn: Set<string>;
  open: Map<string, number>;
}

/** Who is active, on leave today, signed in to work, and how many open chats each holds. */
export async function availability(
  tx: Tx,
  organizationId: string,
  userIds: string[],
  timeZone: string,
  now: Date,
): Promise<Availability> {
  if (!userIds.length)
    return { active: new Set(), onLeave: new Set(), signedIn: new Set(), open: new Map() };
  const [users, leave, shifts, load] = await Promise.all([
    tx.user.findMany({
      where: {
        id: { in: userIds },
        organizationId,
        status: 'active',
        deletedAt: null,
        roles: { none: { role: { level: FOUNDER_LEVEL } } },
      },
      select: { id: true },
    }),
    tx.leaveDay.findMany({
      where: { userId: { in: userIds }, day: localDate(now, timeZone) },
      select: { userId: true },
    }),
    tx.attendanceShift.findMany({
      where: { userId: { in: userIds }, openKey: { not: null } },
      select: { userId: true },
    }),
    tx.conversation.groupBy({
      by: ['assigneeId'],
      where: { organizationId, status: { in: ['open', 'snoozed'] }, assigneeId: { in: userIds } },
      _count: { _all: true },
    }),
  ]);
  return {
    active: new Set(users.map((u) => u.id)),
    onLeave: new Set(leave.map((l) => l.userId)),
    signedIn: new Set(shifts.map((s) => s.userId)),
    open: new Map(load.map((r) => [r.assigneeId ?? '', r._count._all])),
  };
}

/** May this person take a lead now? (Active, not on leave, under capacity, signed in if asked.) */
export function isAvailable(
  a: Availability,
  m: { userId: string; capacity: number | null },
  opts: { onlyAvailable: boolean; requireSignedIn: boolean },
): boolean {
  if (!a.active.has(m.userId)) return false;
  if (opts.onlyAvailable && a.onLeave.has(m.userId)) return false;
  if (opts.requireSignedIn && !a.signedIn.has(m.userId)) return false;
  if (m.capacity !== null && (a.open.get(m.userId) ?? 0) >= m.capacity) return false;
  return true;
}

export function parseMembers(raw: unknown): PoolMember[] {
  const r = z.array(poolMemberSchema).safeParse(raw);
  return r.success ? r.data : [];
}

/**
 * Picks the next consultant from a team and saves its position. The pool row is locked for the
 * rest of the transaction, so simultaneous leads queue up and are shared exactly in turn.
 */
export async function pickFromPool(
  tx: Tx,
  input: {
    organizationId: string;
    poolId: string;
    facts: LeadFacts;
    timeZone: string;
    exclude?: readonly string[];
    now?: Date;
    /** Rule tests: choose without saving the position. */
    dryRun?: boolean;
  },
): Promise<{ userId: string | null; method: DistributionMethod | null; reason: string | null }> {
  const now = input.now ?? new Date();
  const locked = input.dryRun
    ? await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM lead_pools WHERE id = ${input.poolId}::uuid AND organization_id = ${input.organizationId}::uuid
          AND enabled AND deleted_at IS NULL`
    : await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM lead_pools WHERE id = ${input.poolId}::uuid AND organization_id = ${input.organizationId}::uuid
          AND enabled AND deleted_at IS NULL
        FOR UPDATE`;
  if (!locked.length) return { userId: null, method: null, reason: 'The team is switched off.' };
  const pool = await tx.leadPool.findUniqueOrThrow({ where: { id: input.poolId } });
  const method = pool.method as DistributionMethod;
  const members = parseMembers(pool.members);
  const a = await availability(
    tx,
    input.organizationId,
    members.map((m) => m.userId),
    input.timeZone,
    now,
  );
  const exclude = new Set(input.exclude ?? []);
  const pool1 = method === 'skill_based' ? skillFilter(members, input.facts) : members;
  const order = new Map(members.map((m, i) => [m.userId, i]));
  const eligible: Candidate[] = pool1
    .filter((m) => !exclude.has(m.userId))
    .filter((m) =>
      isAvailable(a, m, {
        onlyAvailable: pool.onlyAvailable,
        requireSignedIn: pool.requireSignedIn,
      }),
    )
    .map((m) => ({
      userId: m.userId,
      weight: m.weight,
      openLeads: a.open.get(m.userId) ?? 0,
      order: order.get(m.userId) ?? 0,
    }));
  const choice = chooseMember(method, members, eligible, (pool.rrState ?? {}) as PoolState);
  if (!choice)
    return {
      userId: null,
      method,
      reason: `Nobody in ${pool.name} is available (on leave, at capacity, inactive or not signed in).`,
    };
  if (!input.dryRun)
    await tx.leadPool.update({
      where: { id: pool.id },
      data: { rrState: { last: choice.state.last ?? null, cw: choice.state.cw ?? {} } },
    });
  return { userId: choice.userId, method, reason: null };
}
