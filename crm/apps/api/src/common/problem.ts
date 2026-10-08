import { HttpException } from '@nestjs/common';
import { PROBLEM_TYPES } from '@flydesk/shared';

type ProblemKey = keyof typeof PROBLEM_TYPES;

const TITLES: Record<ProblemKey, string> = {
  validation: 'The request is not valid',
  unauthenticated: 'You need to sign in',
  forbidden: 'You do not have access to this',
  mfaRequired: 'Two-step verification is required',
  passwordChangeRequired: 'Choose a new password to continue',
  notFound: 'Not found',
  conflict: 'This changed since you loaded it',
  rateLimited: 'Too many attempts. Try again shortly',
  notConfigured: 'This feature is not configured yet',
  internal: 'Something went wrong on our side',
};

/** Throw to return an RFC 9457 problem response. */
export class Problem extends HttpException {
  constructor(
    readonly kind: ProblemKey,
    status: number,
    readonly detail?: string,
    readonly errors?: { path: string; message: string }[],
  ) {
    super(detail ?? TITLES[kind], status);
  }

  get type(): string {
    return PROBLEM_TYPES[this.kind];
  }

  get title(): string {
    return TITLES[this.kind];
  }

  static validation(errors: { path: string; message: string }[]): Problem {
    return new Problem('validation', 400, undefined, errors);
  }
  static unauthenticated(detail?: string): Problem {
    return new Problem('unauthenticated', 401, detail);
  }
  static forbidden(detail?: string): Problem {
    return new Problem('forbidden', 403, detail);
  }
  static notFound(detail?: string): Problem {
    return new Problem('notFound', 404, detail);
  }
  static conflict(detail?: string): Problem {
    return new Problem('conflict', 409, detail);
  }
  static rateLimited(detail?: string): Problem {
    return new Problem('rateLimited', 429, detail);
  }
  static notConfigured(detail: string): Problem {
    return new Problem('notConfigured', 503, detail);
  }
}
