import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export interface RequestContext {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
  /** The connected app's key this request came in with (ADR 0072); audited with every change. */
  apiKeyId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const requestContext = {
  get: (): RequestContext | undefined => storage.getStore(),
  run: <T>(ctx: RequestContext, fn: () => T): T => storage.run(ctx, fn),
};

const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

/** Assigns a correlation ID (honouring a well-formed inbound X-Request-Id) and echoes it back. */
export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const inbound = req.header('x-request-id');
  const requestId = inbound && REQUEST_ID.test(inbound) ? inbound : randomUUID();
  res.setHeader('X-Request-Id', requestId);
  storage.run(
    { requestId, ip: req.ip ?? null, userAgent: req.header('user-agent')?.slice(0, 512) ?? null },
    next,
  );
}
