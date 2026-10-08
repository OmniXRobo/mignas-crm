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

export type DepartmentKey =
  'sales' | 'visa_ops' | 'immigration' | 'bookings' | 'finance' | 'hr' | 'marketing' | 'management';

export type RoleLevel = 0 | 1 | 2 | 3 | 4;

export interface RoleDefinition {
  key: string;
  name: string;
  level: RoleLevel;
  department: DepartmentKey | null;
  /** Member of the sealed HR security domain. */
  hrDomain: boolean;
  grants: Grant[];
}

const g = (key: PermissionKey, scope: Scope, opts: { ap?: boolean } = {}): Grant => ({
  key,
  scope,
  ...(opts.ap ? { approval: true } : {}),
});

/**
 * Every staff member: own sessions, own leave, own employee self-service, and chats (the Founder:
 * "Founder, Owners, Admins, Staffs are all can manage Chats"). A chat assigned to someone is
 * visible only to them and to Admins and above; unassigned chats are open to take (ADR 0016).
 */
const STAFF_BASE: Grant[] = [
  g('conversation.read', 'own'),
  g('conversation.reply', 'own'),
  g('note.read', 'own'),
  g('note.create', 'own'),
  g('session.read', 'own'),
  g('session.revoke', 'own'),
  g('leave.request', 'own'),
  g('employee.read', 'own'),
];

/** Every department manager, scoped to their department. */
const MANAGER_BASE: Grant[] = [
  ...STAFF_BASE,
  // Admins see and hand out every chat, whichever department it came in on.
  g('conversation.read', 'all'),
  g('conversation.reply', 'all'),
  g('conversation.assign', 'all'),
  g('note.read', 'all'),
  g('note.create', 'all'),
  g('user.read', 'department'),
  g('approval.read', 'department'),
  g('approval.decide', 'department'),
  g('settings.read', 'all'),
  g('report.read', 'department'),
  g('automation.edit', 'department'),
  g('automation.publish', 'department', { ap: true }),
  g('data_export.create', 'department', { ap: true }),
  // Interview panels and direct reports (limited HR self-service for line managers).
  g('scorecard.submit', 'own'),
  g('employee.read', 'team'),
  g('leave.approve', 'team'),
  g('requisition.create', 'department'),
];

const CUSTOMER_MANAGER: Grant[] = [
  g('contact.read', 'department'),
  g('contact.update', 'department'),
  g('contact.merge', 'department', { ap: true }),
  g('lead.read', 'department'),
  g('lead.update', 'department'),
  g('deal.read', 'department'),
  g('deal.update', 'department'),
  g('quote.read', 'department'),
  g('quote.create', 'department'),
  g('discount.approve', 'department', { ap: true }),
  g('cost_margin.read', 'department'),
  g('commission.read', 'team'),
  g('refund.request', 'department'),
];

const EXECUTIVE_BASE: Grant[] = [
  ...STAFF_BASE,
  g('report.read', 'own'),
  g('commission.read', 'own'),
];

const CUSTOMER_EXECUTIVE: Grant[] = [
  g('contact.read', 'own'),
  g('contact.update', 'own'),
  g('refund.request', 'own'),
];

/**
 * Company-wide Admin (the Founder, 2026-10-07): runs day-to-day work across every department and
 * adds staff (staff IDs or email logins) but cannot create Owners or other Admins, change roles,
 * or see HR, pay or finance approvals. Role levels keep them from managing anyone at level 2 or up.
 */
const ADMIN_GRANTS: Grant[] = [
  ...[...MANAGER_BASE, ...CUSTOMER_MANAGER].map((gr) =>
    gr.scope === 'department' ? { ...gr, scope: 'all' as const } : gr,
  ),
  g('user.read', 'all'),
  g('user.invite', 'all'),
  g('user.offboard', 'all'),
  g('role.read', 'all'),
  g('visa_case.read', 'all'),
  g('visa_case.update', 'all'),
  g('custody_log.read', 'all'),
  g('custody_log.create', 'all'),
  g('booking.read', 'all'),
  g('booking.update', 'all'),
  g('invoice.read', 'all'),
  g('payment.read', 'all'),
  g('template.submit', 'all'),
];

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
  'discount.approve',
  'case_outcome.change',
  'refund.approve',
  'commission_rule.manage',
  'requisition.approve',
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
      hrDomain: true,
      grants: founderGrants(all),
    },
    {
      key: 'owner',
      name: 'Owner',
      level: 1,
      department: 'management',
      hrDomain: true,
      grants: ownerGrants(all),
    },
    {
      key: 'admin',
      name: 'Admin',
      level: 2,
      department: 'management',
      hrDomain: false,
      grants: ADMIN_GRANTS,
    },
    {
      key: 'sales_manager',
      name: 'Sales Manager',
      level: 2,
      department: 'sales',
      hrDomain: false,
      grants: [...MANAGER_BASE, ...CUSTOMER_MANAGER],
    },
    {
      key: 'visa_ops_manager',
      name: 'Visa Operations Manager',
      level: 2,
      department: 'visa_ops',
      hrDomain: false,
      grants: [
        ...MANAGER_BASE,
        ...CUSTOMER_MANAGER,
        g('visa_case.read', 'department'),
        g('visa_case.update', 'department'),
        g('case_outcome.change', 'department', { ap: true }),
        g('custody_log.read', 'department'),
        g('custody_log.create', 'department'),
        g('passport.view_full', 'department'),
      ],
    },
    {
      key: 'immigration_manager',
      name: 'Immigration Manager',
      level: 2,
      department: 'immigration',
      hrDomain: false,
      grants: [
        ...MANAGER_BASE,
        ...CUSTOMER_MANAGER,
        g('visa_case.read', 'department'),
        g('visa_case.update', 'department'),
        g('case_outcome.change', 'department', { ap: true }),
        g('custody_log.read', 'department'),
        g('custody_log.create', 'department'),
        g('passport.view_full', 'department'),
      ],
    },
    {
      key: 'bookings_manager',
      name: 'Bookings Manager',
      level: 2,
      department: 'bookings',
      hrDomain: false,
      grants: [
        ...MANAGER_BASE,
        ...CUSTOMER_MANAGER,
        g('booking.read', 'department'),
        g('booking.update', 'department'),
        g('supplier.read', 'department'),
        g('supplier.update', 'department'),
      ],
    },
    {
      key: 'finance_manager',
      name: 'Finance Manager',
      level: 2,
      department: 'finance',
      hrDomain: false,
      grants: [
        ...MANAGER_BASE,
        g('contact.read', 'department'),
        g('cost_margin.read', 'department'),
        g('invoice.read', 'department'),
        g('invoice.issue', 'department'),
        g('payment.read', 'department'),
        g('payment.record', 'department'),
        g('refund.approve', 'department', { ap: true }),
        g('supplier.read', 'department'),
        g('supplier.update', 'department'),
        g('commission.read', 'department'),
      ],
    },
    {
      key: 'hr_manager',
      name: 'HR Manager',
      level: 2,
      department: 'hr',
      hrDomain: true,
      grants: [
        ...MANAGER_BASE,
        g('hr_inbox.read', 'all'),
        g('requisition.create', 'all'),
        g('requisition.approve', 'all', { ap: true }),
        g('candidate.read', 'all'),
        g('candidate.update', 'all'),
        g('scorecard.submit', 'all'),
        g('offer.issue', 'all', { ap: true }),
        g('employee.read', 'all'),
        g('employee.update', 'all'),
        g('compensation.read', 'all'),
        g('leave.approve', 'all'),
      ],
    },
    {
      key: 'marketing_manager',
      name: 'Marketing Manager',
      level: 2,
      department: 'marketing',
      hrDomain: false,
      grants: [
        ...MANAGER_BASE,
        g('contact.read', 'department'),
        g('broadcast.send', 'department', { ap: true }),
        g('template.submit', 'department'),
        g('report.read', 'department'),
      ],
    },
    {
      key: 'sales_executive',
      name: 'Sales Executive',
      level: 3,
      department: 'sales',
      hrDomain: false,
      grants: [
        ...EXECUTIVE_BASE,
        ...CUSTOMER_EXECUTIVE,
        g('lead.read', 'own'),
        g('lead.update', 'own'),
        g('deal.read', 'own'),
        g('deal.update', 'own'),
        g('quote.read', 'own'),
        g('quote.create', 'own'),
      ],
    },
    {
      key: 'visa_executive',
      name: 'Document/Visa Executive',
      level: 3,
      department: 'visa_ops',
      hrDomain: false,
      grants: [
        ...EXECUTIVE_BASE,
        ...CUSTOMER_EXECUTIVE,
        g('visa_case.read', 'own'),
        g('visa_case.update', 'own'),
        g('custody_log.read', 'own'),
        g('custody_log.create', 'own'),
      ],
    },
    {
      key: 'booking_agent',
      name: 'Booking Agent',
      level: 3,
      department: 'bookings',
      hrDomain: false,
      grants: [
        ...EXECUTIVE_BASE,
        ...CUSTOMER_EXECUTIVE,
        g('booking.read', 'own'),
        g('booking.update', 'own'),
        g('supplier.read', 'branch'),
        g('quote.read', 'own'),
        g('quote.create', 'own'),
      ],
    },
    {
      key: 'recruiter',
      name: 'Recruiter',
      level: 3,
      department: 'hr',
      hrDomain: true,
      grants: [
        ...EXECUTIVE_BASE,
        g('hr_inbox.read', 'own'),
        g('candidate.read', 'own'),
        g('candidate.update', 'own'),
        g('scorecard.submit', 'own'),
      ],
    },
    {
      key: 'accountant',
      name: 'Accountant',
      level: 3,
      department: 'finance',
      hrDomain: false,
      grants: [
        ...EXECUTIVE_BASE,
        g('contact.read', 'own'),
        g('invoice.read', 'own'),
        g('invoice.issue', 'own'),
        g('payment.read', 'own'),
        g('payment.record', 'own'),
        g('refund.request', 'own'),
      ],
    },
  ];
}
