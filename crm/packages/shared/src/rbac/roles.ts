import { type PermissionKey, type Scope } from './catalog.js';

/**
 * Seeded default roles. Mirrors docs/RBAC_MATRIX.md. The Founder can clone and edit roles at
 * runtime; these are only the initial state and the fixture for the permission-matrix tests.
 */
export interface Grant {
  key: PermissionKey;
  scope: Scope;
  /** Action must go through maker-checker approval. */
  approval?: boolean;
}

export type DepartmentKey = 'management' | 'sales' | 'support' | 'marketing' | 'finance';

export type RoleLevel = 0 | 1 | 2 | 3 | 4;

export interface RoleDefinition {
  key: string;
  name: string;
  level: RoleLevel;
  department: DepartmentKey | null;
  grants: Grant[];
}

const g = (key: PermissionKey, scope: Scope, opts: { ap?: boolean } = {}): Grant => ({
  key,
  scope,
  ...(opts.ap ? { approval: true } : {}),
});

/**
 * Every staff member: own sessions and chats (the Founder: "Founder, Owners, Admins, Staffs are
 * all can manage Chats"). A chat assigned to someone is visible only to them and to Admins and
 * above; unassigned chats are open to take (ADR 0016). Everyone can read the EA catalogue to
 * answer clients.
 */
const STAFF_BASE: Grant[] = [
  g('conversation.read', 'own'),
  g('conversation.reply', 'own'),
  g('conversation.export', 'own'),
  g('note.read', 'own'),
  g('note.create', 'own'),
  g('session.read', 'own'),
  g('session.revoke', 'own'),
  g('product.read', 'all'),
  // Social DMs and comments assigned to them (ADR 0047); unassigned ones only managers see.
  g('social_inbox.read', 'own'),
  g('social_inbox.reply', 'own'),
  // Their own attendance: sign in and out, and their own days and routes (ADR 0048).
  g('attendance.record', 'own'),
  g('attendance.read', 'own'),
  // Hand their own chats and leads to a colleague, with a note (ADR 0062).
  g('conversation.transfer', 'own'),
  // Their own follow-ups and tasks (ADR 0062).
  g('task.read', 'own'),
  g('task.manage', 'own'),
  // Their own company mailbox: inbox, sent mail, sending and their signature (ADR 0065).
  g('email.use', 'own'),
];

/** Team leaders, scoped to their department. */
const TEAM_LEADER_GRANTS: Grant[] = [
  ...STAFF_BASE,
  // Team leaders see and hand out every chat, whichever department it came in on.
  g('conversation.read', 'all'),
  g('conversation.reply', 'all'),
  g('conversation.assign', 'all'),
  g('conversation.export', 'all'),
  g('conversation.transfer', 'all'),
  g('note.read', 'all'),
  g('note.create', 'all'),
  g('social_inbox.read', 'all'),
  g('social_inbox.reply', 'all'),
  g('social_inbox.assign', 'all'),
  g('user.read', 'department'),
  g('approval.read', 'department'),
  g('approval.decide', 'department'),
  g('settings.read', 'all'),
  g('report.read', 'department'),
  g('automation.edit', 'department'),
  g('automation.publish', 'department', { ap: true }),
  g('data_export.create', 'department', { ap: true }),
  g('contact.read', 'department'),
  g('contact.update', 'department'),
  g('contact.merge', 'department', { ap: true }),
  g('lead.read', 'department'),
  g('lead.update', 'department'),
  // Import a lead register for their department's consultants, and export it (ADR 0067).
  g('lead.import', 'department'),
  g('lead.export', 'department'),
  g('deal.read', 'department'),
  g('deal.update', 'department'),
  g('refund.request', 'department'),
  g('license.read', 'department'),
  g('payment.read', 'department'),
  g('trading_account.read', 'department'),
  // Attendance, sign-in points and routes of the people in their department (ADR 0048).
  g('attendance.read', 'department'),
  // Lead assignment dashboard and manual overrides for their department (ADR 0052).
  g('lead_routing.read', 'department'),
  g('lead_routing.assign', 'department'),
  // Follow-ups and tasks of their department (ADR 0062).
  g('task.read', 'department'),
  g('task.manage', 'department'),
];

const STAFF_GRANTS: Grant[] = [
  ...STAFF_BASE,
  g('report.read', 'own'),
  g('contact.read', 'own'),
  g('contact.update', 'own'),
  g('lead.read', 'own'),
  g('lead.update', 'own'),
  // Download their own leads in the lead register's format (ADR 0067).
  g('lead.export', 'own'),
  g('deal.read', 'own'),
  g('deal.update', 'own'),
  g('refund.request', 'own'),
  g('license.read', 'own'),
  g('payment.read', 'own'),
  g('trading_account.read', 'own'),
];

/**
 * Company-wide Admin (ADR 0025): runs day-to-day work and adds staff (staff IDs or email logins)
 * but cannot create Owners or other Admins, change roles, change the EA catalogue, revoke licences
 * or approve refunds. Role levels keep them from managing anyone at level 2 or up.
 */
const ADMIN_GRANTS: Grant[] = [
  ...TEAM_LEADER_GRANTS.map((gr) =>
    gr.scope === 'department' || gr.scope === 'own' ? { ...gr, scope: 'all' as const } : gr,
  ).filter((gr) => !gr.key.startsWith('session.')),
  g('session.read', 'own'),
  g('session.revoke', 'own'),
  g('user.read', 'all'),
  g('user.invite', 'all'),
  g('user.offboard', 'all'),
  g('role.read', 'all'),
  g('template.submit', 'all'),
  // Add, change and remove products in the WhatsApp catalogue (ADR 0063).
  g('catalog.manage', 'all'),
  g('license.issue', 'all'),
  g('payment.verify', 'all'),
  g('trading_account.manage', 'all'),
  g('social_account.manage', 'all'),
  g('social_post.create', 'all'),
  g('social_post.approve', 'all'),
  g('social_report.read', 'all'),
  // Everyone's attendance (read comes from the team leader grants at `all`); attendance settings
  // and closing a shift someone forgot to sign out of (ADR 0048).
  g('attendance.manage', 'all'),
  // Lead automation: mappings, rules, teams and escalation (ADR 0052).
  g('lead_routing.manage', 'all'),
  // The company mail server and who has connected a mailbox; never anyone's mail (ADR 0065).
  g('email.manage', 'all'),
];

/**
 * Social Media Manager (ADR 0047): connects the business's social accounts, runs the social inbox
 * and hands its chats to consultants, and makes and approves AI-drafted posts.
 */
const SOCIAL_MANAGER_GRANTS: Grant[] = [
  ...STAFF_BASE,
  g('social_inbox.read', 'all'),
  g('social_inbox.reply', 'all'),
  g('social_inbox.assign', 'all'),
  g('social_account.manage', 'all'),
  g('social_post.create', 'all'),
  g('social_post.approve', 'all'),
  g('social_report.read', 'all'),
];

/**
 * Marketing Manager (ADR 0052): runs social publishing (library, schedules, approvals) and maps
 * ad campaigns to teams; sees the lead dashboard company-wide but does not hand out chats.
 */
const MARKETING_MANAGER_GRANTS: Grant[] = [
  ...SOCIAL_MANAGER_GRANTS,
  g('report.read', 'all'),
  g('lead_routing.read', 'all'),
  g('lead_routing.manage', 'all'),
];

/**
 * Sales Manager (ADR 0052): every chat and lead, assignment rules and teams, manual overrides and
 * the unassigned queue, company-wide.
 */
const SALES_MANAGER_GRANTS: Grant[] = [
  ...STAFF_BASE,
  g('conversation.read', 'all'),
  g('conversation.reply', 'all'),
  g('conversation.assign', 'all'),
  g('conversation.export', 'all'),
  g('conversation.transfer', 'all'),
  g('note.read', 'all'),
  g('note.create', 'all'),
  g('contact.read', 'all'),
  g('contact.update', 'all'),
  g('lead.read', 'all'),
  g('lead.update', 'all'),
  g('lead.import', 'all'),
  g('lead.export', 'all'),
  g('deal.read', 'all'),
  g('deal.update', 'all'),
  g('user.read', 'all'),
  g('report.read', 'all'),
  g('settings.read', 'all'),
  g('attendance.read', 'all'),
  g('lead_routing.read', 'all'),
  g('lead_routing.manage', 'all'),
  g('lead_routing.assign', 'all'),
  g('task.read', 'all'),
  g('task.manage', 'all'),
];

/** Department Manager (ADR 0052): a team leader for one department, with its lead dashboard. */
const DEPARTMENT_MANAGER_GRANTS: Grant[] = [...TEAM_LEADER_GRANTS];

const FOUNDER_APPROVAL: ReadonlySet<PermissionKey> = new Set<PermissionKey>([
  'contact.delete',
  'refund.approve',
  'data_export.create',
]);

function founderGrants(all: readonly PermissionKey[]): Grant[] {
  return all.map((key) => g(key, 'all', { ap: FOUNDER_APPROVAL.has(key) }));
}

/** Owners get everything the Founder has except system-level control. */
const OWNER_DENIED: ReadonlySet<PermissionKey> = new Set<PermissionKey>([
  'integration.manage',
  'role.manage',
  'impersonation.start',
  'feature_flag.manage',
  'api_key.manage',
]);
const OWNER_APPROVAL: ReadonlySet<PermissionKey> = new Set<PermissionKey>([
  'contact.delete',
  'refund.approve',
  'data_export.create',
]);

function ownerGrants(all: readonly PermissionKey[]): Grant[] {
  return all
    .filter((key) => !OWNER_DENIED.has(key))
    .map((key) => g(key, 'all', { ap: OWNER_APPROVAL.has(key) }));
}

export function buildDefaultRoles(all: readonly PermissionKey[]): RoleDefinition[] {
  return [
    {
      key: 'founder',
      name: 'Founder',
      level: 0,
      department: 'management',
      grants: founderGrants(all),
    },
    {
      key: 'owner',
      name: 'Owner',
      level: 1,
      department: 'management',
      grants: ownerGrants(all),
    },
    {
      key: 'admin',
      name: 'Admin',
      level: 2,
      department: 'management',
      grants: ADMIN_GRANTS,
    },
    {
      key: 'team_leader',
      name: 'Team Leader',
      level: 2,
      department: 'sales',
      grants: TEAM_LEADER_GRANTS,
    },
    {
      key: 'social_manager',
      name: 'Social Media Manager',
      level: 3,
      department: 'marketing',
      grants: SOCIAL_MANAGER_GRANTS,
    },
    {
      key: 'marketing_manager',
      name: 'Marketing Manager',
      level: 2,
      department: 'marketing',
      grants: MARKETING_MANAGER_GRANTS,
    },
    {
      key: 'sales_manager',
      name: 'Sales Manager',
      level: 2,
      department: 'sales',
      grants: SALES_MANAGER_GRANTS,
    },
    {
      key: 'department_manager',
      name: 'Department Manager',
      level: 2,
      department: 'sales',
      grants: DEPARTMENT_MANAGER_GRANTS,
    },
    {
      key: 'staff',
      name: 'Staff',
      level: 3,
      department: 'sales',
      grants: STAFF_GRANTS,
    },
  ];
}
