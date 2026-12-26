import type { ApiKeyIdentity, StaffPrincipal } from '@flydesk/shared';

export interface StaffActor extends StaffPrincipal {
  sessionId: string;
  stage: 'mfa_pending' | 'enroll_pending' | 'active';
  /** What they sign in with: their email, or their staff ID when they have no email (ADR 0025). */
  email: string;
  displayName: string;
  /** Lowest (most powerful) role level the user holds; 4 if none. */
  level: number;
  roles: { key: string; name: string; level: number }[];
  impersonatorId: string | null;
  /** One-time password still in use; only auth routes are allowed until it changes. */
  passwordMustChange: boolean;
}

export interface PortalActor {
  kind: 'client';
  sessionId: string;
  portalAccountId: string;
  organizationId: string;
  email: string;
  displayName: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express's own augmentation point.
  namespace Express {
    interface Request {
      staff?: StaffActor;
      portal?: PortalActor;
      apiKey?: ApiKeyIdentity;
    }
  }
}
