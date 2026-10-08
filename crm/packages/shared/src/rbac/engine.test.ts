import { describe, expect, it } from 'vitest';
import { ALL_PERMISSION_KEYS, HR_SEALED_KEYS, type PermissionKey } from './catalog.js';
import {
  authorize,
  effectiveGrant,
  type RecordRef,
  scopeFilter,
  type StaffPrincipal,
} from './engine.js';
import { buildDefaultRoles, type RoleDefinition } from './roles.js';

const ORG = 'org-1';
const roles = buildDefaultRoles(ALL_PERMISSION_KEYS);
const role = (key: string): RoleDefinition => {
  const r = roles.find((x) => x.key === key);
  if (!r) throw new Error(`role ${key} missing`);
  return r;
};

function principal(roleKey: string, over: Partial<StaffPrincipal> = {}): StaffPrincipal {
  const r = role(roleKey);
  return {
    kind: 'staff',
    userId: `u-${roleKey}`,
    organizationId: ORG,
    branchId: 'dubai',
    departmentIds: [`dept-${r.department ?? 'none'}`],
    teamIds: [`team-${r.department ?? 'none'}`],
    hrDomain: r.hrDomain,
    grants: r.grants,
    ...over,
  };
}

const rec = (over: Partial<RecordRef> = {}): RecordRef => ({
  organizationId: ORG,
  branchId: 'dubai',
  departmentId: 'dept-sales',
  teamId: 'team-sales',
  ownerId: 'someone-else',
  ...over,
});

describe('catalog', () => {
  it('has unique permission keys', () => {
    expect(new Set(ALL_PERMISSION_KEYS).size).toBe(ALL_PERMISSION_KEYS.length);
  });

  it('seeds only known permission keys', () => {
    for (const r of roles) for (const g of r.grants) expect(ALL_PERMISSION_KEYS).toContain(g.key);
  });
});

describe('founder (L0)', () => {
  const p = principal('founder');
  it('holds every permission at scope all', () => {
    for (const key of ALL_PERMISSION_KEYS) {
      const d = authorize(p, key, rec());
      expect(d.allowed, key).toBe(true);
      if (d.allowed) expect(d.scope).toBe('all');
    }
  });
  it('reveals passports without re-authentication and needs approval to export', () => {
    const d = authorize(p, 'passport.view_full');
    expect(d.allowed).toBe(true);
    const e = authorize(p, 'data_export.create');
    expect(e.allowed && e.requiresApproval).toBe(true);
  });
});

describe('owner (L1)', () => {
  const p = principal('owner');
  it.each<PermissionKey>([
    'integration.manage',
    'role.manage',
    'impersonation.start',
    'feature_flag.manage',
    'api_key.manage',
  ])('cannot %s', (key) => {
    expect(authorize(p, key).allowed).toBe(false);
  });
  it('sees integration health and all business data', () => {
    expect(authorize(p, 'integration.read').allowed).toBe(true);
    expect(authorize(p, 'invoice.read', rec({ departmentId: 'dept-finance' })).allowed).toBe(true);
  });
  it('refunds go through maker-checker', () => {
    const d = authorize(p, 'refund.approve');
    expect(d.allowed && d.requiresApproval).toBe(true);
  });
});

describe('department managers (L2)', () => {
  it('see their own department only', () => {
    const p = principal('sales_manager');
    expect(authorize(p, 'lead.read', rec({ departmentId: 'dept-sales' })).allowed).toBe(true);
    expect(authorize(p, 'lead.read', rec({ departmentId: 'dept-visa_ops' }))).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
  });
  it('see and assign every chat, whichever department it came in on', () => {
    for (const role of ['sales_manager', 'finance_manager', 'hr_manager']) {
      const p = principal(role);
      for (const key of ['conversation.read', 'conversation.assign'] as const)
        expect(authorize(p, key, rec({ departmentId: 'dept-visa_ops' })).allowed).toBe(true);
    }
  });
  it('need approval to merge contacts', () => {
    const d = authorize(principal('sales_manager'), 'contact.merge');
    expect(d.allowed && d.requiresApproval).toBe(true);
  });
  it('cannot touch system settings or secrets', () => {
    for (const key of [
      'integration.manage',
      'role.manage',
      'settings.manage',
      'feature_flag.manage',
    ] as const) {
      expect(authorize(principal('visa_ops_manager'), key).allowed).toBe(false);
    }
  });
  it('only visa and immigration managers can reveal passports', () => {
    expect(authorize(principal('sales_manager'), 'passport.view_full').allowed).toBe(false);
    expect(authorize(principal('visa_ops_manager'), 'passport.view_full').allowed).toBe(true);
  });
});

describe('company-wide admin (L2)', () => {
  const p = principal('admin');
  it('works across every department and adds staff', () => {
    for (const key of [
      'contact.read',
      'conversation.assign',
      'user.invite',
      'user.offboard',
    ] as const)
      expect(authorize(p, key, rec({ departmentId: 'dept-visa_ops' })).allowed, key).toBe(true);
  });

  it('cannot change roles, touch system settings, or see HR and pay', () => {
    for (const key of [
      'role.manage',
      'integration.manage',
      'feature_flag.manage',
      'candidate.read',
      'compensation.read',
      'refund.approve',
    ] as const)
      expect(authorize(p, key, rec()).allowed, key).toBe(false);
  });
});

describe('executives (L3)', () => {
  const p = principal('sales_executive');
  it('see only records they own', () => {
    expect(authorize(p, 'lead.read', rec({ ownerId: p.userId })).allowed).toBe(true);
    expect(authorize(p, 'lead.read', rec()).allowed).toBe(false);
  });
  it('never see cost price or margin', () => {
    expect(authorize(p, 'cost_margin.read').allowed).toBe(false);
  });
  it('can request but not approve refunds', () => {
    expect(authorize(p, 'refund.request', rec({ ownerId: p.userId })).allowed).toBe(true);
    expect(authorize(p, 'refund.approve').allowed).toBe(false);
  });
  it('booking agents read suppliers branch-wide', () => {
    const agent = principal('booking_agent');
    expect(authorize(agent, 'supplier.read', rec({ departmentId: 'dept-finance' })).allowed).toBe(
      true,
    );
    expect(authorize(agent, 'supplier.read', rec({ branchId: 'abu-dhabi' })).allowed).toBe(false);
  });
});

describe('HR security domain', () => {
  const nonHr = roles.filter((r) => !r.hrDomain).map((r) => r.key);
  it.each(nonHr)('%s holds no sealed HR permission', (key) => {
    const p = principal(key);
    for (const k of HR_SEALED_KEYS) expect(authorize(p, k as PermissionKey).allowed, k).toBe(false);
  });
  it('a misconfigured role cannot leak HR data to a non-HR user', () => {
    const p = principal('sales_manager', { grants: [{ key: 'candidate.read', scope: 'all' }] });
    expect(authorize(p, 'candidate.read')).toEqual({ allowed: false, reason: 'hr_domain' });
  });
  it('HR manager sees candidates and compensation', () => {
    const p = principal('hr_manager');
    expect(authorize(p, 'candidate.read', rec()).allowed).toBe(true);
    expect(authorize(p, 'compensation.read').allowed).toBe(true);
  });
  it('recruiters see only candidates assigned to them', () => {
    const p = principal('recruiter');
    expect(authorize(p, 'candidate.read', rec({ ownerId: p.userId })).allowed).toBe(true);
    expect(authorize(p, 'candidate.read', rec()).allowed).toBe(false);
  });
  it('line managers approve leave for their team but cannot read candidates', () => {
    const p = principal('bookings_manager');
    expect(authorize(p, 'leave.approve', rec({ teamId: 'team-bookings' })).allowed).toBe(true);
    expect(authorize(p, 'candidate.read').allowed).toBe(false);
  });
});

describe('tenancy', () => {
  it('denies records from another organization even at scope all', () => {
    expect(
      authorize(principal('founder'), 'contact.read', rec({ organizationId: 'org-2' })),
    ).toEqual({
      allowed: false,
      reason: 'other_organization',
    });
  });
});

describe('grant merging and filters', () => {
  it('takes the widest scope across roles', () => {
    const p = principal('sales_executive', {
      grants: [...role('sales_executive').grants, ...role('sales_manager').grants],
    });
    expect(effectiveGrant(p, 'lead.read')?.scope).toBe('department');
  });
  it('builds repository filters from scope', () => {
    expect(scopeFilter(principal('sales_executive'), 'lead.read')).toEqual({
      organizationId: ORG,
      kind: 'own',
      userId: 'u-sales_executive',
    });
    expect(scopeFilter(principal('founder'), 'lead.read')).toEqual({
      organizationId: ORG,
      kind: 'all',
    });
    expect(scopeFilter(principal('accountant'), 'lead.read')).toBeNull();
  });
});
