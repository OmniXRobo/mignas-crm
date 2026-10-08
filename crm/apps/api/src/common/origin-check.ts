import type { NextFunction, Request, Response } from 'express';
import { PROBLEM_TYPES } from '@flydesk/shared';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence for cookie-authenticated requests: state-changing requests must come from one of
 * our own origins. Webhooks (server-to-server, signature-verified) are exempt by path.
 */
export function originCheck(
  allowed: readonly string[],
  exemptPrefixes: readonly string[] = ['/api/v1/webhooks/'],
) {
  const allow = new Set(allowed.map((o) => new URL(o).origin));
  return (req: Request, res: Response, next: NextFunction): void => {
    if (SAFE.has(req.method) || exemptPrefixes.some((p) => req.path.startsWith(p))) {
      next();
      return;
    }
    const origin = req.header('origin') ?? originFromReferer(req.header('referer'));
    if (origin && allow.has(origin)) {
      next();
      return;
    }
    res
      .status(403)
      .type('application/problem+json')
      .json({
        type: PROBLEM_TYPES.forbidden,
        title: 'Request origin not allowed',
        status: 403,
        requestId: res.getHeader('X-Request-Id') ?? 'unknown',
      });
  };
}

function originFromReferer(referer: string | undefined): string | undefined {
  if (!referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return undefined;
  }
}
