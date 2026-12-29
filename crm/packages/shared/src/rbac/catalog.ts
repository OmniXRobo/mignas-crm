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
  conversation: ['read', 'reply', 'assign', 'export', 'transfer'],
  note: ['read', 'create'],
  contact: ['read', 'update', 'merge', 'delete'],
  lead: ['read', 'update', 'import', 'export'],
  deal: ['read', 'update'],
  refund: ['request', 'approve'],
  broadcast: ['send'],
  template: ['submit'],
  /** Products in the WhatsApp catalogue (Meta Commerce Manager), ADR 0063. */
  catalog: ['manage'],
  automation: ['edit', 'publish'],
  report: ['read'],

  // EA store (ADR 0031)
  product: ['read', 'manage'],
  license: ['read', 'issue', 'revoke'],
  payment: ['read', 'verify'],
  trading_account: ['read', 'manage'],
  ai_agent: ['manage'],

  // Social media (ADR 0047)
  social_inbox: ['read', 'reply', 'assign'],
  social_post: ['create', 'approve'],
  social_account: ['manage'],
  /** The social media report and its exports (ADR 0074). */
  social_report: ['read'],

  // Attendance and field tracking (ADR 0048)
  attendance: ['record', 'read', 'manage'],

  // Lead assignment, campaign mapping and distribution (ADR 0052)
  lead_routing: ['read', 'manage', 'assign'],

  // Follow-ups and tasks (ADR 0062)
  task: ['read', 'manage'],

  // Company email: each person's own mailbox (ADR 0065)
  email: ['use', 'manage'],
} as const;

export type Resource = keyof typeof RESOURCES;
export type ActionOf<R extends Resource> = (typeof RESOURCES)[R][number];
export type PermissionKey = { [R in Resource]: `${R}.${ActionOf<R>}` }[Resource];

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
