/** RFC 9457 problem details, as returned by every API error. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  /** Correlation ID to quote to support. */
  requestId: string;
  errors?: { path: string; message: string }[];
}

export const PROBLEM_TYPES = {
  validation: 'https://flydesk.dev/problems/validation',
  unauthenticated: 'https://flydesk.dev/problems/unauthenticated',
  forbidden: 'https://flydesk.dev/problems/forbidden',
  mfaRequired: 'https://flydesk.dev/problems/mfa-required',
  passwordChangeRequired: 'https://flydesk.dev/problems/password-change-required',
  notFound: 'https://flydesk.dev/problems/not-found',
  conflict: 'https://flydesk.dev/problems/conflict',
  rateLimited: 'https://flydesk.dev/problems/rate-limited',
  notConfigured: 'https://flydesk.dev/problems/not-configured',
  internal: 'https://flydesk.dev/problems/internal',
} as const;
