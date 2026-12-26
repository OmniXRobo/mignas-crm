import { Injectable } from '@nestjs/common';
import {
  API_ACCESS,
  API_KEY_PREFIX,
  apiAccessPermissions,
  type ApiKeyIdentity,
} from '@flydesk/shared';
import type { Request } from 'express';
import { Problem } from '../common/problem.js';
import { requestContext } from '../common/request-context.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FOUNDER_LEVEL } from '../users/founder-privacy.js';
import type { StaffActor } from './principal.js';
import { SessionService } from './session.service.js';
import { sha256 } from './tokens.js';

const LAST_USED_WRITE_MS = 60_000;

/** Turns a connected app's API key into the member of staff it acts as (ADR 0072). */
@Injectable()
export class ApiKeyAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
  ) {}

  private keyOf(req: Request): string | null {
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.header('authorization') ?? '')?.[1];
    const key = bearer ?? req.header('x-api-key')?.trim();
    return key?.startsWith(API_KEY_PREFIX) ? key : null;
  }

  async authenticate(req: Request): Promise<{ actor: StaffActor; identity: ApiKeyIdentity }> {
    const refused = () => Problem.unauthenticated('The API key is missing, wrong or revoked.');
    const key = this.keyOf(req);
    if (!key) throw refused();
    const row = await this.prisma.db.apiKey.findUnique({ where: { keyHash: sha256(key) } });
    if (!row || row.revokedAt) throw refused();
    const person = await this.sessions.actorForUser(row.actsAsUserId);
    // The Founder's account is never lent to an app, even if the person became Founder later.
    if (person?.organizationId !== row.organizationId || person.level === FOUNDER_LEVEL)
      throw refused();
    const permitted = apiAccessPermissions(row.access);
    const ctx = requestContext.get();
    if (ctx) ctx.apiKeyId = row.id;
    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > LAST_USED_WRITE_MS)
      void this.prisma.db.apiKey
        .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
        .catch(() => undefined);
    return {
      actor: { ...person, grants: person.grants.filter((g) => permitted.has(g.key)) },
      identity: {
        name: row.name,
        actsAs: person.displayName,
        access: API_ACCESS.filter((a) => row.access.includes(a)),
      },
    };
  }
}
