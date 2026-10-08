/**
 * Permission catalog: every resource and the actions that exist on it.
 * A permission key is `resource.action`. Keep in sync with docs/RBAC_MATRIX.md.
 */
export const RESOURCES = {
  // System
  user: ['read', 'invite', 'update', 'offboard'],
  role: ['read', 'manage'],
  session: ['read', 'revoke'],
  audit_log: ['read'],
  feature_flag: ['read', 'manage'],
  integration: ['read', 'manage'],
  settings: ['read', 'manage'],
  approval: ['read', 'decide'],
  impersonation: ['start'],
  api_key: ['manage'],
  data_export: ['create'],

  // Business
  conversation: ['read', 'reply', 'assign'],
  note: ['read', 'create'],
  contact: ['read', 'update', 'merge', 'delete'],
  passport: ['view_full'],
  lead: ['read', 'update'],
  deal: ['read', 'update'],
  quote: ['read', 'create'],
  discount: ['approve'],
  cost_margin: ['read'],
  visa_case: ['read', 'update'],
  case_outcome: ['change'],
  custody_log: ['read', 'create'],
  booking: ['read', 'update'],
  supplier: ['read', 'update'],
  invoice: ['read', 'issue'],
  payment: ['read', 'record'],
  refund: ['request', 'approve'],
  commission: ['read'],
  commission_rule: ['manage'],
  broadcast: ['send'],
  template: ['submit'],
  automation: ['edit', 'publish'],
  report: ['read'],

  // HR (sealed domain)
  hr_inbox: ['read'],
  requisition: ['create', 'approve'],
  candidate: ['read', 'update'],
  scorecard: ['submit'],
  offer: ['issue'],
  employee: ['read', 'update'],
  compensation: ['read'],
  leave: ['request', 'approve'],
} as const;

export type Resource = keyof typeof RESOURCES;
export type ActionOf<R extends Resource> = (typeof RESOURCES)[R][number];
export type PermissionKey = { [R in Resource]: `${R}.${ActionOf<R>}` }[Resource];

/** Resources that belong to the sealed HR security domain. */
export const HR_RESOURCES: ReadonlySet<Resource> = new Set<Resource>([
  'hr_inbox',
  'requisition',
  'candidate',
  'scorecard',
  'offer',
  'employee',
  'compensation',
  'leave',
]);

/**
 * Permissions that only members of the HR security domain may ever hold, whatever a role says.
 * Line-manager self-service (own/team employee view, leave approval, scorecards) is not sealed.
 */
export const HR_SEALED_KEYS: ReadonlySet<string> = new Set([
  'hr_inbox.read',
  'candidate.read',
  'candidate.update',
  'offer.issue',
  'compensation.read',
  'employee.update',
  'requisition.approve',
]);

export const ALL_PERMISSION_KEYS: readonly PermissionKey[] = (
  Object.entries(RESOURCES) as [Resource, readonly string[]][]
).flatMap(([r, actions]) => actions.map((a) => `${r}.${a}` as PermissionKey));

export function isPermissionKey(value: string): value is PermissionKey {
  return (ALL_PERMISSION_KEYS as readonly string[]).includes(value);
}

export function resourceOf(key: PermissionKey): Resource {
  return key.slice(0, key.indexOf('.')) as Resource;
}

/** Data scopes, narrowest first. */
export const SCOPES = ['own', 'team', 'department', 'branch', 'all'] as const;
export type Scope = (typeof SCOPES)[number];

export function scopeRank(scope: Scope): number {
  return SCOPES.indexOf(scope);
}

export function widestScope(a: Scope, b: Scope): Scope {
  return scopeRank(a) >= scopeRank(b) ? a : b;
}
