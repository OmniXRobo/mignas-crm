import { Inject, Injectable } from '@nestjs/common';
import { authorize, type ScopeFilter, scopeFilter } from '@flydesk/shared';
import { generateTemporaryPassword, hashPassword, type Prisma } from '@flydesk/db';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { SessionService } from '../auth/session.service.js';
import { newToken, sha256 } from '../auth/tokens.js';
import { ENV, type Env } from '../config/env.js';
import { Problem } from '../common/problem.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { visibleUsers } from './founder-privacy.js';

/** Invite links last 30 days (owner request: no short expiry). */
const INVITE_TTL_MS = 30 * 24 * 60 * 60_000;

export interface UserListItem {
  id: string;
  email: string | null;
  /** Staff ID for people who sign in without an email (ADR 0025). */
  loginId: string | null;
  displayName: string;
  status: string;
  department: string | null;
  roles: { key: string; name: string; level: number }[];
  lastLoginAt: string | null;
  mfaEnrolled: boolean;
  /** Still on a temporary password they must replace at their next sign-in. */
  temporaryPassword: boolean;
}

export interface InviteOptions {
  roles: { key: string; name: string; level: number; department: string | null }[];
  departments: { key: string; name: string }[];
}

export interface InviteResult {
  userId: string;
  /** Set for an invite link; null when the account was made with a temporary password. */
  inviteUrl: string | null;
  emailSent: boolean;
  /** Shown once to the creator; only a hash is stored. */
  temporaryPassword: string | null;
}

/** Translate an RBAC scope into a Prisma `where` on users. */
function userWhere(filter: ScopeFilter): Prisma.UserWhereInput {
  const base: Prisma.UserWhereInput = { organizationId: filter.organizationId, deletedAt: null };
  switch (filter.kind) {
    case 'all':
      return base;
    case 'branch':
      return { ...base, branchId: filter.branchId };
    case 'department':
      return { ...base, departmentId: { in: [...filter.departmentIds] } };
    case 'team':
      return {
        ...base,
        OR: [{ teams: { some: { teamId: { in: [...filter.teamIds] } } } }, { id: filter.userId }],
      };
    case 'own':
      return { ...base, id: filter.userId };
  }
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
    private readonly mail: MailService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async list(actor: StaffActor): Promise<UserListItem[]> {
    const filter = scopeFilter(actor, 'user.read');
    if (!filter) throw Problem.forbidden();
    const users = await this.prisma.db.user.findMany({
      where: { AND: [userWhere(filter), visibleUsers(actor)] },
      include: {
        roles: { include: { role: { select: { key: true, name: true, level: true } } } },
        department: { select: { name: true } },
        totp: { select: { confirmedAt: true } },
      },
      orderBy: { displayName: 'asc' },
      take: 500,
    });
    return users.map((u) => ({
      id: u.id,
      email: u.email,
      loginId: u.loginId,
      displayName: u.displayName,
      status: u.status,
      department: u.department?.name ?? null,
      roles: u.roles.map((r) => r.role).sort((a, b) => a.level - b.level),
      lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
      mfaEnrolled: Boolean(u.totp?.confirmedAt),
      temporaryPassword: u.status === 'active' && u.passwordMustChange,
    }));
  }

  /** Roles and departments the actor may use in an invite or role change. */
  async inviteOptions(actor: StaffActor): Promise<InviteOptions> {
    const [roles, departments] = await Promise.all([
      this.prisma.db.role.findMany({
        where: { organizationId: actor.organizationId },
        select: { key: true, name: true, level: true, departmentKey: true },
        orderBy: [{ level: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.db.department.findMany({
        where: { organizationId: actor.organizationId },
        select: { id: true, key: true, name: true },
        orderBy: { name: 'asc' },
      }),
    ]);
    return {
      roles: roles
        .filter((r) => r.level > actor.level || (actor.level === 0 && r.level === 0))
        .map((r) => ({ key: r.key, name: r.name, level: r.level, department: r.departmentKey })),
      departments: departments
        .filter(
          (d) =>
            authorize(actor, 'user.invite', {
              organizationId: actor.organizationId,
              branchId: actor.branchId,
              departmentId: d.id,
            }).allowed,
        )
        .map((d) => ({ key: d.key, name: d.name })),
    };
  }

  /**
   * Add a staff member, either with an invite link (they choose their password) or with a
   * temporary password the creator hands over; that one never expires and must be replaced at
   * first sign-in (ADR 0023). The creator may only grant roles strictly less powerful than their
   * own, except a Founder, who may add another Founder (1–2 Founder accounts are expected).
   */
  async invite(
    actor: StaffActor,
    input: {
      /** Exactly one of email and loginId (a staff ID, ADR 0025). */
      email?: string | undefined;
      loginId?: string | undefined;
      displayName: string;
      roleKeys: string[];
      departmentKey?: string | undefined;
      method?: 'invite' | 'password' | undefined;
      /** The creator's own choice of first password; generated when left out. */
      password?: string | undefined;
    },
  ): Promise<InviteResult> {
    const email = input.email ?? null;
    const loginId = email ? null : (input.loginId ?? null);
    if (!email && !loginId)
      throw Problem.validation([{ path: 'email', message: 'Enter an email or a staff ID.' }]);
    // A staff ID has no email to send a link to, so it always starts with a password.
    const withPassword = input.method === 'password' || !email;
    const roles = await this.prisma.db.role.findMany({
      where: { organizationId: actor.organizationId, key: { in: input.roleKeys } },
    });
    if (roles.length !== new Set(input.roleKeys).size)
      throw Problem.validation([{ path: 'roleKeys', message: 'One or more roles do not exist.' }]);
    for (const r of roles) {
      const allowed = r.level > actor.level || (actor.level === 0 && r.level === 0);
      if (!allowed) throw Problem.forbidden(`You cannot grant the ${r.name} role.`);
    }
    const department = input.departmentKey
      ? await this.prisma.db.department.findUnique({
          where: {
            organizationId_key: { organizationId: actor.organizationId, key: input.departmentKey },
          },
        })
      : null;
    if (input.departmentKey && !department)
      throw Problem.validation([{ path: 'departmentKey', message: 'Unknown department.' }]);
    // Checked even without a department: a department-scoped manager must name their own.
    if (
      !authorize(actor, 'user.invite', {
        organizationId: actor.organizationId,
        branchId: actor.branchId,
        departmentId: department?.id ?? null,
      }).allowed
    ) {
      throw Problem.forbidden('You can only invite people into your own department.');
    }

    const exists = await this.prisma.db.user.findUnique({
      where: email
        ? { organizationId_email: { organizationId: actor.organizationId, email } }
        : {
            organizationId_loginId: {
              organizationId: actor.organizationId,
              loginId: loginId ?? '',
            },
          },
    });
    if (exists)
      throw email
        ? Problem.conflict('Someone with this email already has an account.')
        : Problem.validation([
            { path: 'loginId', message: 'This staff ID is taken. Try another.' },
          ]);

    const token = newToken();
    const temporaryPassword = withPassword ? (input.password ?? generateTemporaryPassword()) : null;
    const passwordHash = temporaryPassword ? await hashPassword(temporaryPassword) : null;
    const user = await this.prisma.db.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          organizationId: actor.organizationId,
          branchId: actor.branchId,
          departmentId: department?.id ?? null,
          email,
          loginId,
          displayName: input.displayName,
          createdBy: actor.userId,
          roles: { create: roles.map((r) => ({ roleId: r.id, grantedBy: actor.userId })) },
          ...(passwordHash
            ? { status: 'active', passwordHash, passwordMustChange: true }
            : {
                status: 'invited',
                invites: {
                  create: {
                    tokenHash: sha256(token),
                    expiresAt: new Date(Date.now() + INVITE_TTL_MS),
                    createdBy: actor.userId,
                  },
                },
              }),
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: passwordHash ? 'user.created_with_password' : 'user.invited',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'user',
        entityId: created.id,
        diff: {
          email,
          loginId,
          displayName: input.displayName,
          roles: input.roleKeys,
          department: input.departmentKey ?? null,
          method: passwordHash ? 'password' : 'invite',
        },
      });
      return created;
    });

    // The password is never emailed: the creator hands it over themselves.
    if (temporaryPassword || !email)
      return { userId: user.id, inviteUrl: null, emailSent: false, temporaryPassword };
    const inviteUrl = `${this.env.STAFF_ORIGIN}/invite/${token}`;
    let emailSent = false;
    if (this.mail.configured) {
      // Signed by the company, not the inviter, so a Founder's name never reaches anyone (ADR 0015).
      await this.mail.send({
        to: email,
        subject: 'You have been invited to the Demo Travel CRM',
        text: `Hello ${input.displayName},\n\nDemo Travel LLC invited you to the Demo Travel CRM.\nSet your password here (valid for 30 days):\n${inviteUrl}\n\nThe first time you sign in on a device you will enter a code from Google Authenticator.\n`,
      });
      emailSent = true;
    }
    return { userId: user.id, inviteUrl, emailSent, temporaryPassword: null };
  }

  /** Loads another staff member the actor may manage (offboard, reset) or throws. */
  private async manageable(actor: StaffActor, userId: string) {
    if (userId === actor.userId) throw Problem.conflict('You cannot do this to your own account.');
    const target = await this.prisma.db.user.findFirst({
      where: {
        id: userId,
        organizationId: actor.organizationId,
        deletedAt: null,
        ...visibleUsers(actor),
      },
      include: { roles: { include: { role: true } } },
    });
    if (!target) throw Problem.notFound();
    const decision = authorize(actor, 'user.offboard', {
      organizationId: target.organizationId,
      branchId: target.branchId,
      departmentId: target.departmentId,
      ownerId: target.id,
    });
    if (!decision.allowed) throw Problem.forbidden();
    const targetLevel = Math.min(4, ...target.roles.map((r) => r.role.level));
    if (targetLevel <= actor.level && actor.level !== 0)
      throw Problem.forbidden('You cannot manage someone at or above your level.');
    return target;
  }

  /**
   * Lost phone: remove the person's Google Authenticator setup, forget their trusted devices and
   * sign them out. They scan a new QR code at their next sign-in.
   */
  async resetAuthenticator(actor: StaffActor, userId: string): Promise<void> {
    await this.manageable(actor, userId);
    await this.prisma.db.$transaction(async (tx) => {
      const now = new Date();
      await tx.mfaTotp.deleteMany({ where: { userId } });
      await tx.trustedDevice.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now, revokeReason: 'authenticator_reset' },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'mfa.authenticator_reset',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'user',
        entityId: userId,
      });
    });
  }

  /** Instantly revokes every session. Open work reassignment joins this when those modules exist. */
  /**
   * Forgotten password, or a temporary one that was lost before first use: replaces it with a new
   * temporary password (shown once), signs them out everywhere and unlocks the account. An invite
   * that was never accepted becomes an active account. Their authenticator stays as it is.
   */
  async newTemporaryPassword(
    actor: StaffActor,
    userId: string,
  ): Promise<{ temporaryPassword: string }> {
    const target = await this.manageable(actor, userId);
    if (target.status !== 'active' && target.status !== 'invited')
      throw Problem.conflict('This account is not active.');
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hashPassword(temporaryPassword);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          passwordHash,
          passwordMustChange: true,
          status: 'active',
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      // An unused invite link would otherwise still let someone set a password.
      await tx.userInvite.updateMany({
        where: { userId, acceptedAt: null },
        data: { expiresAt: new Date() },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'user.temporary_password_set',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'user',
        entityId: userId,
      });
    });
    await this.sessions.revokeAllForUser(userId, 'password_reset');
    return { temporaryPassword };
  }

  async offboard(
    actor: StaffActor,
    userId: string,
    reason: string,
  ): Promise<{ sessionsRevoked: number }> {
    const target = await this.manageable(actor, userId);
    if (target.status === 'offboarded') return { sessionsRevoked: 0 };

    const sessionsRevoked = await this.prisma.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { status: 'offboarded', updatedBy: actor.userId, version: { increment: 1 } },
      });
      const revoked = await tx.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date(), revokeReason: 'offboarded' },
      });
      await tx.trustedDevice.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'user.offboarded',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'user',
        entityId: userId,
        diff: { status: { from: target.status, to: 'offboarded' } },
        metadata: { reason, sessionsRevoked: revoked.count },
      });
      return revoked.count;
    });
    return { sessionsRevoked };
  }

  /** Replace a user's roles. Guarded by role.manage (Founder). */
  async setRoles(actor: StaffActor, userId: string, roleKeys: string[]): Promise<void> {
    const target = await this.prisma.db.user.findFirst({
      where: { id: userId, organizationId: actor.organizationId, ...visibleUsers(actor) },
      include: { roles: { include: { role: true } } },
    });
    if (!target) throw Problem.notFound();
    const roles = await this.prisma.db.role.findMany({
      where: { organizationId: actor.organizationId, key: { in: roleKeys } },
    });
    if (roles.length !== new Set(roleKeys).size)
      throw Problem.validation([{ path: 'roleKeys', message: 'One or more roles do not exist.' }]);
    if (userId === actor.userId && !roles.some((r) => r.level === 0) && actor.level === 0) {
      const founders = await this.prisma.db.userRole.count({
        where: {
          role: { key: 'founder', organizationId: actor.organizationId },
          user: { status: 'active' },
        },
      });
      if (founders <= 1)
        throw Problem.conflict(
          'You are the only Founder. Add another Founder before removing your own Founder role.',
        );
    }
    await this.prisma.db.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId } });
      await tx.userRole.createMany({
        data: roles.map((r) => ({ userId, roleId: r.id, grantedBy: actor.userId })),
      });
      await tx.user.update({
        where: { id: userId },
        data: { updatedBy: actor.userId, version: { increment: 1 } },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'user.roles_changed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'user',
        entityId: userId,
        diff: { roles: { from: target.roles.map((r) => r.role.key), to: roleKeys } },
      });
    });
    // Sessions carry no cached grants, so the change applies on the user's next request.
  }
}
