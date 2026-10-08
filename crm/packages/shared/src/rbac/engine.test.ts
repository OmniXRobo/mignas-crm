import { describe, expect, it } from 'vitest';
import { ALL_PERMISSION_KEYS, type PermissionKey } from './catalog.js';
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
  it('needs approval to export', () => {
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
    expect(authorize(p, 'payment.read', rec({ departmentId: 'dept-finance' })).allowed).toBe(true);
    expect(authorize(p, 'product.manage').allowed).toBe(true);
    expect(authorize(p, 'license.revoke').allowed).toBe(true);
  });
  it('refunds go through maker-checker', () => {
    const d = authorize(p, 'refund.approve');
    expect(d.allowed && d.requiresApproval).toBe(true);
  });
});

describe('team leaders (L2)', () => {
  const p = principal('team_leader');
  it('see their own department only', () => {
    expect(authorize(p, 'lead.read', rec({ departmentId: 'dept-sales' })).allowed).toBe(true);
    expect(authorize(p, 'lead.read', rec({ departmentId: 'dept-support' }))).toEqual({
      allowed: false,
      reason: 'out_of_scope',
    });
  });
  it('see and assign every chat, whichever department it came in on', () => {
    for (const key of ['conversation.read', 'conversation.assign'] as const)
      expect(authorize(p, key, rec({ departmentId: 'dept-support' })).allowed).toBe(true);
  });
  it('need approval to merge contacts', () => {
    const d = authorize(p, 'contact.merge');
    expect(d.allowed && d.requiresApproval).toBe(true);
  });
  it('cannot touch system settings, secrets, payments or licences', () => {
    for (const key of [
      'integration.manage',
      'role.manage',
      'settings.manage',
      'feature_flag.manage',
      'payment.verify',
      'license.issue',
      'product.manage',
    ] as const) {
      expect(authorize(p, key).allowed, key).toBe(false);
    }
  });
});

describe('company-wide admin (L2)', () => {
  const p = principal('admin');
  it('works across every department, adds staff and confirms payments', () => {
    for (const key of [
      'contact.read',
      'conversation.assign',
      'conversation.export',
      'user.invite',
      'user.offboard',
      'payment.verify',
      'license.issue',
      'trading_account.manage',
    ] as const)
      expect(authorize(p, key, rec({ departmentId: 'dept-support' })).allowed, key).toBe(true);
  });

  it('cannot change roles, system settings, the EA catalogue or approve refunds', () => {
    for (const key of [
      'role.manage',
      'integration.manage',
      'feature_flag.manage',
      'product.manage',
      'license.revoke',
      'refund.approve',
    ] as const)
      expect(authorize(p, key, rec()).allowed, key).toBe(false);
  });
});

describe('staff (L3)', () => {
  const p = principal('staff');
  it('see only records they own', () => {
    expect(authorize(p, 'lead.read', rec({ ownerId: p.userId })).allowed).toBe(true);
    expect(authorize(p, 'lead.read', rec()).allowed).toBe(false);
    expect(authorize(p, 'license.read', rec({ ownerId: p.userId })).allowed).toBe(true);
    expect(authorize(p, 'license.read', rec()).allowed).toBe(false);
  });
  it('read the EA catalogue to answer clients', () => {
    expect(authorize(p, 'product.read', rec()).allowed).toBe(true);
    expect(authorize(p, 'product.manage').allowed).toBe(false);
  });
  it('can request but not approve refunds, and cannot confirm payments', () => {
    expect(authorize(p, 'refund.request', rec({ ownerId: p.userId })).allowed).toBe(true);
    expect(authorize(p, 'refund.approve').allowed).toBe(false);
    expect(authorize(p, 'payment.verify').allowed).toBe(false);
  });
  it('export only their own chats', () => {
    expect(authorize(p, 'conversation.export', rec({ ownerId: p.userId })).allowed).toBe(true);
    expect(authorize(p, 'conversation.export', rec()).allowed).toBe(false);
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
    const p = principal('staff', {
      grants: [...role('staff').grants, ...role('team_leader').grants],
    });
    expect(effectiveGrant(p, 'lead.read')?.scope).toBe('department');
  });
  it('builds repository filters from scope', () => {
    expect(scopeFilter(principal('staff'), 'lead.read')).toEqual({
      organizationId: ORG,
      kind: 'own',
      userId: 'u-staff',
    });
    expect(scopeFilter(principal('founder'), 'lead.read')).toEqual({
      organizationId: ORG,
      kind: 'all',
    });
    expect(scopeFilter(principal('staff'), 'payment.verify')).toBeNull();
  });
});
