import { Injectable } from '@nestjs/common';
import type { Prisma, Session } from '@flydesk/db';
import { type Grant, grantsWithoutModules } from '@flydesk/shared';
import { requestContext } from '../common/request-context.js';
import { Problem } from '../common/problem.js';
import { AuditService } from '../audit/audit.service.js';
import { ModulesService } from '../prisma/modules.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { PortalActor, StaffActor } from './principal.js';
import { newToken, sha256 } from './tokens.js';

const MINUTE = 60_000;
export const ACCESS_TTL_MS = 15 * MINUTE;
/** A session that has passed the password step but not MFA lives only this long. */
export const PENDING_TTL_MS = 10 * MINUTE;
/**
 * Idle lifetimes. Every refresh pushes the end out again (sliding), so a device stays signed in
 * until someone presses Sign out (owner, 2026-10-08: "never ask login again in that device").
 * 400 days is the longest a browser keeps a cookie; a new device still has to sign in.
 */
export const STAFF_SESSION_TTL_MS = 400 * 24 * 60 * MINUTE;
export const PORTAL_SESSION_TTL_MS = 400 * 24 * 60 * MINUTE;
/** A second refresh with the just-rotated token inside this window is a tab race, not theft. */
const REFRESH_RACE_MS = 15_000;
const LAST_SEEN_WRITE_MS = MINUTE;

export interface IssuedTokens {
  sessionId: string;
  access: string;
  accessExpiresAt: Date;
  refresh: string;
  refreshExpiresAt: Date;
}

type Stage = StaffActor['stage'];

const STAFF_INCLUDE = {
  roles: { include: { role: { include: { permissions: true } } } },
  teams: { include: { team: { select: { id: true, departmentId: true } } } },
} as const;

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly modules: ModulesService,
  ) {}

  async createStaffSession(userId: string, stage: Stage): Promise<IssuedTokens> {
    const now = Date.now();
    const ttl = stage === 'active' ? STAFF_SESSION_TTL_MS : PENDING_TTL_MS;
    return this.create({ principalType: 'staff', userId, stage }, now, ttl);
  }

  async createPortalSession(portalAccountId: string): Promise<IssuedTokens> {
    return this.create(
      { principalType: 'client', portalAccountId, stage: 'active' },
      Date.now(),
      PORTAL_SESSION_TTL_MS,
    );
  }

  private async create(
    who:
      | { principalType: 'staff'; userId: string; stage: Stage }
      | { principalType: 'client'; portalAccountId: string; stage: 'active' },
    now: number,
    ttl: number,
  ): Promise<IssuedTokens> {
    const ctx = requestContext.get();
    const access = newToken();
    const refresh = newToken();
    const accessExpiresAt = new Date(now + Math.min(ACCESS_TTL_MS, ttl));
    const expiresAt = new Date(now + ttl);
    const session = await this.prisma.db.session.create({
      data: {
        ...who,
        accessHash: sha256(access),
        accessExpiresAt,
        refreshHash: sha256(refresh),
        expiresAt,
        ip: ctx?.ip ?? null,
        userAgent: ctx?.userAgent ?? null,
      },
    });
    return { sessionId: session.id, access, accessExpiresAt, refresh, refreshExpiresAt: expiresAt };
  }

  /**
   * After MFA: move a pending session to active with brand-new tokens (prevents fixation of the
   * pre-MFA token) and the full session lifetime.
   */
  async promote(sessionId: string): Promise<IssuedTokens> {
    const now = Date.now();
    const access = newToken();
    const refresh = newToken();
    const accessExpiresAt = new Date(now + ACCESS_TTL_MS);
    const expiresAt = new Date(now + STAFF_SESSION_TTL_MS);
    await this.prisma.db.session.update({
      where: { id: sessionId },
      data: {
        stage: 'active',
        accessHash: sha256(access),
        accessExpiresAt,
        refreshHash: sha256(refresh),
        previousRefreshHash: null,
        expiresAt,
      },
    });
    return { sessionId, access, accessExpiresAt, refresh, refreshExpiresAt: expiresAt };
  }

  /** Rotate refresh token. Reuse of an old refresh token revokes the whole session. */
  async refresh(refreshToken: string, kind: 'staff' | 'client'): Promise<IssuedTokens> {
    const hash = sha256(refreshToken);
    const now = Date.now();
    const session = await this.prisma.db.session.findUnique({ where: { refreshHash: hash } });
    if (!session) {
      await this.handlePossibleReuse(hash, now);
      throw Problem.unauthenticated('Your session has ended. Sign in again.');
    }
    if (
      session.principalType !== kind ||
      session.revokedAt ||
      session.stage !== 'active' ||
      session.expiresAt.getTime() <= now
    ) {
      throw Problem.unauthenticated('Your session has ended. Sign in again.');
    }
    const access = newToken();
    const refresh = newToken();
    const ttl = kind === 'staff' ? STAFF_SESSION_TTL_MS : PORTAL_SESSION_TTL_MS;
    const expiresAt = new Date(now + ttl);
    const accessExpiresAt = new Date(now + ACCESS_TTL_MS);
    const updated = await this.prisma.db.session.updateMany({
      where: { id: session.id, refreshHash: hash },
      data: {
        accessHash: sha256(access),
        accessExpiresAt,
        expiresAt,
        refreshHash: sha256(refresh),
        previousRefreshHash: hash,
        refreshRotatedAt: new Date(now),
        lastSeenAt: new Date(now),
      },
    });
    if (updated.count !== 1) throw Problem.conflict('Session refresh already in progress. Retry.');
    return {
      sessionId: session.id,
      access,
      accessExpiresAt,
      refresh,
      refreshExpiresAt: expiresAt,
    };
  }

  private async handlePossibleReuse(hash: string, now: number): Promise<void> {
    const reused = await this.prisma.db.session.findUnique({
      where: { previousRefreshHash: hash },
      include: {
        user: { select: { organizationId: true } },
        portalAccount: { select: { organizationId: true } },
      },
    });
    if (!reused || reused.revokedAt) return;
    if (reused.refreshRotatedAt && now - reused.refreshRotatedAt.getTime() < REFRESH_RACE_MS) {
      throw Problem.conflict('Session refresh already in progress. Retry.');
    }
    await this.revoke(reused.id, 'refresh_token_reuse');
    const organizationId = reused.user?.organizationId ?? reused.portalAccount?.organizationId;
    if (organizationId) {
      await this.audit.record({
        organizationId,
        action: 'auth.refresh_reuse_detected',
        actorType: reused.principalType === 'staff' ? 'user' : 'client',
        actorId: reused.userId ?? reused.portalAccountId,
        entityType: 'session',
        entityId: reused.id,
        outcome: 'denied',
      });
    }
  }

  async revoke(sessionId: string, reason: string): Promise<void> {
    await this.prisma.db.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: reason },
    });
  }

  async revokeAllForUser(
    userId: string,
    reason: string,
    exceptSessionId?: string,
  ): Promise<number> {
    const r = await this.prisma.db.session.updateMany({
      where: {
        userId,
        revokedAt: null,
        ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
      },
      data: { revokedAt: new Date(), revokeReason: reason },
    });
    return r.count;
  }

  /** Resolve a staff access token into a principal, or null if invalid/expired/revoked. */
  async authenticateStaff(accessToken: string): Promise<StaffActor | null> {
    const now = Date.now();
    const session = await this.prisma.db.session.findUnique({
      where: { accessHash: sha256(accessToken) },
      include: { user: { include: STAFF_INCLUDE } },
    });
    if (!session?.user || !this.isLive(session, now, 'staff')) return null;
    const user = session.user;
    if (user.status !== 'active' || user.deletedAt) return null;
    this.touch(session, now);
    return this.actorOf(user, session.id, session.stage, session.impersonatorId);
  }

  /**
   * The rights of an active member of staff, for work the system does on their behalf (an
   * appointment reminder sent from their chat, ADR 0045). Not a sign-in: no session exists.
   */
  async actorForUser(userId: string): Promise<StaffActor | null> {
    const user = await this.prisma.db.user.findUnique({
      where: { id: userId },
      include: STAFF_INCLUDE,
    });
    if (user?.status !== 'active' || user.deletedAt) return null;
    return this.actorOf(user, 'system', 'active', null);
  }

  private async actorOf(
    user: Prisma.UserGetPayload<{ include: typeof STAFF_INCLUDE }>,
    sessionId: string,
    stage: StaffActor['stage'],
    impersonatorId: string | null,
  ): Promise<StaffActor> {
    const roles = user.roles.map((ur) => ur.role);
    // A switched-off module's permissions are dropped here, so every check and menu follows (ADR 0036).
    const grants: Grant[] = grantsWithoutModules(
      roles.flatMap((r) =>
        r.permissions.map((p) => ({
          key: p.permissionKey as Grant['key'],
          scope: p.scope,
          ...(p.approval ? { approval: true } : {}),
        })),
      ),
      await this.modules.disabled(user.organizationId),
    );
    const departmentIds = new Set<string>(user.teams.map((t) => t.team.departmentId));
    if (user.departmentId) departmentIds.add(user.departmentId);

    return {
      kind: 'staff',
      userId: user.id,
      organizationId: user.organizationId,
      branchId: user.branchId,
      departmentIds: [...departmentIds],
      teamIds: user.teams.map((t) => t.team.id),
      grants,
      sessionId,
      stage,
      email: user.email ?? user.loginId ?? '',
      displayName: user.displayName,
      passwordMustChange: user.passwordMustChange,
      level: roles.length ? Math.min(...roles.map((r) => r.level)) : 4,
      roles: roles
        .map((r) => ({ key: r.key, name: r.name, level: r.level }))
        .sort((a, b) => a.level - b.level),
      impersonatorId,
    };
  }

  async authenticatePortal(accessToken: string): Promise<PortalActor | null> {
    const now = Date.now();
    const session = await this.prisma.db.session.findUnique({
      where: { accessHash: sha256(accessToken) },
      include: { portalAccount: true },
    });
    if (!session?.portalAccount || !this.isLive(session, now, 'client')) return null;
    if (session.portalAccount.status !== 'active') return null;
    this.touch(session, now);
    return {
      kind: 'client',
      sessionId: session.id,
      portalAccountId: session.portalAccount.id,
      organizationId: session.portalAccount.organizationId,
      email: session.portalAccount.email,
      displayName: session.portalAccount.displayName,
    };
  }

  private isLive(session: Session, now: number, kind: 'staff' | 'client'): boolean {
    return (
      session.principalType === kind &&
      !session.revokedAt &&
      session.accessExpiresAt.getTime() > now &&
      session.expiresAt.getTime() > now
    );
  }

  /** Update last-seen at most once a minute; never block the request on it. */
  private touch(session: Session, now: number): void {
    if (now - session.lastSeenAt.getTime() < LAST_SEEN_WRITE_MS) return;
    void this.prisma.db.session
      .update({ where: { id: session.id }, data: { lastSeenAt: new Date(now) } })
      .catch(() => undefined);
  }
}
