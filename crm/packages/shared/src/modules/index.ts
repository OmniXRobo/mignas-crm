import type { Grant } from '../rbac/roles.js';
import { type Resource, resourceOf } from '../rbac/catalog.js';

/**
 * Optional business modules (ADR 0036). Each business switches them on or off with a feature
 * flag `module.<key>`; a switched-off module disappears for everyone: its permissions are dropped
 * from every staff session (so menus, pages and API routes vanish together) and its routes answer
 * 404. Core features (inbox, contacts, users, roles, settings) are never modules.
 */
export const MODULES = {
  /** EA store, USDT payments, licences, MT5 accounts, live trading and the client portal (ADR 0031). */
  ea_store: {
    resources: [
      'product',
      'license',
      'payment',
      'trading_account',
    ] as const satisfies readonly Resource[],
    defaultEnabled: true,
    description:
      'EA store: products, USDT payments, licences, MT5 accounts, live trading and the client portal',
  },
  /** Social media accounts, the social inbox and AI-drafted posts (ADR 0047). */
  social: {
    resources: [
      'social_inbox',
      'social_post',
      'social_account',
    ] as const satisfies readonly Resource[],
    defaultEnabled: true,
    description:
      'Social media: inbox, AI posts, content library, scheduling, recurring posts and publishing calendar',
  },
  /** Automatic lead assignment, campaign mapping and distribution (ADR 0052). */
  lead_automation: {
    resources: ['lead_routing'] as const satisfies readonly Resource[],
    defaultEnabled: true,
    description:
      'Lead automation: campaign and WhatsApp mapping, assignment rules, distribution and escalation',
  },
  /** Sign in and out of work with the device's location, and optional live tracking (ADR 0048). */
  attendance: {
    resources: ['attendance'] as const satisfies readonly Resource[],
    defaultEnabled: true,
    description:
      'Attendance: staff sign in and out of work with their location; optional live location of field staff',
  },
  /** Each person's company mailbox (IMAP and SMTP, e.g. Hostinger Email) inside the CRM (ADR 0065). */
  company_email: {
    resources: ['email'] as const satisfies readonly Resource[],
    defaultEnabled: true,
    description:
      'Company email: each person reads, sends and answers their company mailbox (e.g. Hostinger) with their signature',
  },
} as const;

export type ModuleKey = keyof typeof MODULES;

export const MODULE_KEYS = Object.keys(MODULES) as ModuleKey[];

export const moduleFlagKey = (key: ModuleKey): string => `module.${key}`;

export function isModuleKey(value: string): value is ModuleKey {
  return Object.hasOwn(MODULES, value);
}

/** Drop every grant that belongs to a switched-off module. */
export function grantsWithoutModules(
  grants: readonly Grant[],
  disabled: readonly ModuleKey[],
): Grant[] {
  if (!disabled.length) return [...grants];
  const blocked = new Set<Resource>(disabled.flatMap((m) => MODULES[m].resources));
  return grants.filter((g) => !blocked.has(resourceOf(g.key)));
}

/**
 * Staff enter an authenticator code on each new device (ADR 0008). A business can switch it off
 * on the Features page for sign-in with password only (ADR 0043). Missing flag = on.
 */
export const AUTHENTICATOR_FLAG = 'auth.authenticator';
