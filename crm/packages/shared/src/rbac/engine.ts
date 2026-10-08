import { HR_SEALED_KEYS, type PermissionKey, type Scope, scopeRank } from './catalog.js';
import { type Grant } from './roles.js';

/** A staff member as the authorization engine sees them. */
export interface StaffPrincipal {
  kind: 'staff';
  userId: string;
  organizationId: string;
  branchId: string;
  departmentIds: readonly string[];
  teamIds: readonly string[];
  hrDomain: boolean;
  grants: readonly Grant[];
}

/** Ownership coordinates of a record being accessed. */
export interface RecordRef {
  organizationId: string;
  branchId?: string | null;
  departmentId?: string | null;
  teamId?: string | null;
  ownerId?: string | null;
}

export interface EffectiveGrant {
  scope: Scope;
  approval: boolean;
}

export type Decision =
  | { allowed: true; scope: Scope; requiresApproval: boolean }
  | { allowed: false; reason: 'no_grant' | 'hr_domain' | 'out_of_scope' | 'other_organization' };

/** Union of a principal's grants for one permission: widest scope wins; approval ORs across ties. */
export function effectiveGrant(
  principal: StaffPrincipal,
  key: PermissionKey,
): EffectiveGrant | null {
  if (HR_SEALED_KEYS.has(key) && !principal.hrDomain) return null;
  let best: EffectiveGrant | null = null;
  for (const grant of principal.grants) {
    if (grant.key !== key) continue;
    const candidate: EffectiveGrant = {
      scope: grant.scope,
      approval: grant.approval === true,
    };
    if (!best || scopeRank(candidate.scope) > scopeRank(best.scope)) {
      best = candidate;
    } else if (candidate.scope === best.scope) {
      best = {
        scope: best.scope,
        approval: best.approval || candidate.approval,
      };
    }
  }
  return best;
}

function inScope(principal: StaffPrincipal, scope: Scope, record: RecordRef): boolean {
  switch (scope) {
    case 'all':
      return true;
    case 'branch':
      return record.branchId != null && record.branchId === principal.branchId;
    case 'department':
      return record.departmentId != null && principal.departmentIds.includes(record.departmentId);
    case 'team':
      return (
        (record.teamId != null && principal.teamIds.includes(record.teamId)) ||
        record.ownerId === principal.userId
      );
    case 'own':
      return record.ownerId != null && record.ownerId === principal.userId;
  }
}

/**
 * Decide whether the principal may perform `key`, optionally against a specific record.
 * Without a record, answers "may they do this to anything at all" (used for list endpoints,
 * which then apply {@link scopeFilter}).
 */
export function authorize(
  principal: StaffPrincipal,
  key: PermissionKey,
  record?: RecordRef,
): Decision {
  const grant = effectiveGrant(principal, key);
  if (!grant) {
    return {
      allowed: false,
      reason: HR_SEALED_KEYS.has(key) && !principal.hrDomain ? 'hr_domain' : 'no_grant',
    };
  }
  if (record) {
    if (record.organizationId !== principal.organizationId)
      return { allowed: false, reason: 'other_organization' };
    if (!inScope(principal, grant.scope, record)) return { allowed: false, reason: 'out_of_scope' };
  }
  return {
    allowed: true,
    scope: grant.scope,
    requiresApproval: grant.approval,
  };
}

/** Row filter a repository must apply for list queries. `null` means no access at all. */
export type ScopeFilter =
  | { organizationId: string; kind: 'all' }
  | { organizationId: string; kind: 'branch'; branchId: string }
  | { organizationId: string; kind: 'department'; departmentIds: readonly string[] }
  | { organizationId: string; kind: 'team'; teamIds: readonly string[]; userId: string }
  | { organizationId: string; kind: 'own'; userId: string };

export function scopeFilter(principal: StaffPrincipal, key: PermissionKey): ScopeFilter | null {
  const grant = effectiveGrant(principal, key);
  if (!grant) return null;
  const organizationId = principal.organizationId;
  switch (grant.scope) {
    case 'all':
      return { organizationId, kind: 'all' };
    case 'branch':
      return { organizationId, kind: 'branch', branchId: principal.branchId };
    case 'department':
      return { organizationId, kind: 'department', departmentIds: principal.departmentIds };
    case 'team':
      return { organizationId, kind: 'team', teamIds: principal.teamIds, userId: principal.userId };
    case 'own':
      return { organizationId, kind: 'own', userId: principal.userId };
  }
}

/** Combine the grants of several roles (a user may hold more than one). */
export function mergeRoleGrants(roles: readonly { grants: readonly Grant[] }[]): Grant[] {
  return roles.flatMap((r) => r.grants);
}
