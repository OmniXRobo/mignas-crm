import { Inject, Injectable } from '@nestjs/common';
import { hashPassword, verifyAgainstDummy, verifyPassword } from '@flydesk/db';
import type {
  LoginResponse,
  MeResponse,
  Preferences,
  SessionSummary,
  TrustedDevice,
} from '@flydesk/shared';
import { ALL_PERMISSION_KEYS, AUTHENTICATOR_FLAG, authorize } from '@flydesk/shared';
import { AuditService } from '../audit/audit.service.js';
import { ENV, type Env } from '../config/env.js';
import { Problem } from '../common/problem.js';
import { requestContext } from '../common/request-context.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { ModulesService } from '../prisma/modules.service.js';
import { OrganizationContext } from '../prisma/organization.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { StaffActor } from './principal.js';
import { type IssuedTokens, SessionService } from './session.service.js';
import { newToken, sha256 } from './tokens.js';
import { generateTotpSecret, otpauthUrl, verifyTotp } from './totp.js';

const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MS = 15 * 60_000;
/** A trusted browser skips the authenticator code for a year; each sign-in renews it. */
const DEVICE_TTL_MS = 400 * 24 * 60 * 60_000;
const INVALID_CREDENTIALS = 'Email or password is incorrect.';

const totpContext = (userId: string): string => `mfa_totp.secret:${userId}`;

export interface IssuedDevice {
  token: string;
  expiresAt: Date;
}

/**
 * Staff sign-in (ADR 0008): email and password, plus a Google Authenticator code the first time
 * on each browser. After that the browser is trusted and the password alone is enough.
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly org: OrganizationContext,
    private readonly modules: ModulesService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Whether this business asks for an authenticator code on new devices (ADR 0043). */
  authenticatorRequired(organizationId: string): Promise<boolean> {
    return this.modules.flag(organizationId, AUTHENTICATOR_FLAG, true);
  }

  // ───────────── Password step ─────────────

  /** `login` is an email, or a staff ID for staff who have no email (ADR 0025). */
  async login(
    login: string,
    password: string,
    deviceToken: string | undefined,
  ): Promise<{ result: LoginResponse; tokens: IssuedTokens; device: IssuedDevice | null }> {
    const organizationId = await this.org.defaultOrganizationId();
    const email = login.trim().toLowerCase();
    const user = await this.prisma.db.user.findUnique({
      where: email.includes('@')
        ? { organizationId_email: { organizationId, email } }
        : { organizationId_loginId: { organizationId, loginId: email } },
      include: { totp: true },
    });

    if (!user || !user.passwordHash || user.deletedAt) {
      await verifyAgainstDummy(password);
      await this.audit.record({
        organizationId,
        action: 'auth.login_failed',
        actorType: 'anonymous',
        outcome: 'failure',
        metadata: { reason: 'unknown_account', emailHash: sha256(email) },
      });
      throw Problem.unauthenticated(INVALID_CREDENTIALS);
    }

    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      await verifyAgainstDummy(password);
      throw Problem.rateLimited('Too many failed attempts. This account is locked for 15 minutes.');
    }

    const ok = await verifyPassword(user.passwordHash, password);
    if (!ok) {
      const failures = user.failedLoginCount + 1;
      const lock = failures >= MAX_FAILED_LOGINS;
      await this.prisma.db.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: user.id },
          data: lock
            ? { failedLoginCount: 0, lockedUntil: new Date(Date.now() + LOCKOUT_MS) }
            : { failedLoginCount: failures },
        });
        await this.audit.recordIn(tx, {
          organizationId,
          action: lock ? 'auth.account_locked' : 'auth.login_failed',
          actorId: user.id,
          entityType: 'user',
          entityId: user.id,
          outcome: 'failure',
          metadata: { reason: 'bad_password', failures },
        });
      });
      throw Problem.unauthenticated(INVALID_CREDENTIALS);
    }

    if (user.status !== 'active') {
      await this.audit.record({
        organizationId,
        action: 'auth.login_failed',
        actorId: user.id,
        outcome: 'denied',
        metadata: { reason: `status_${user.status}` },
      });
      throw Problem.unauthenticated(INVALID_CREDENTIALS);
    }

    await this.prisma.db.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null },
    });

    // A business that switched the authenticator off signs in with the password alone (ADR 0043).
    if (!(await this.authenticatorRequired(organizationId))) {
      const tokens = await this.sessions.createStaffSession(user.id, 'active');
      await this.recordLogin(organizationId, user.id, tokens.sessionId, 'password');
      return { result: { next: 'done' }, tokens, device: null };
    }

    const enrolled = Boolean(user.totp?.confirmedAt);
    if (enrolled && deviceToken) {
      const device = await this.useTrustedDevice(user.id, deviceToken);
      if (device) {
        const tokens = await this.sessions.createStaffSession(user.id, 'active');
        await this.recordLogin(organizationId, user.id, tokens.sessionId, 'trusted_device');
        return { result: { next: 'done' }, tokens, device };
      }
    }

    const stage = enrolled ? 'mfa_pending' : 'enroll_pending';
    const tokens = await this.sessions.createStaffSession(user.id, stage);
    await this.audit.record({
      organizationId,
      action: 'auth.password_verified',
      actorId: user.id,
      entityType: 'session',
      entityId: tokens.sessionId,
      metadata: { next: stage },
    });
    return { result: { next: enrolled ? 'mfa' : 'enroll' }, tokens, device: null };
  }

  /** Rotates the device token on every use, so a copied cookie stops working after one sign-in. */
  private async useTrustedDevice(userId: string, token: string): Promise<IssuedDevice | null> {
    const now = Date.now();
    const next: IssuedDevice = { token: newToken(), expiresAt: new Date(now + DEVICE_TTL_MS) };
    const ctx = requestContext.get();
    const r = await this.prisma.db.trustedDevice.updateMany({
      where: {
        userId,
        tokenHash: sha256(token),
        revokedAt: null,
        expiresAt: { gt: new Date(now) },
      },
      data: {
        tokenHash: sha256(next.token),
        expiresAt: next.expiresAt,
        lastUsedAt: new Date(now),
        ip: ctx?.ip ?? null,
      },
    });
    return r.count === 1 ? next : null;
  }

  private async trustDevice(actor: StaffActor): Promise<IssuedDevice> {
    const ctx = requestContext.get();
    const device: IssuedDevice = {
      token: newToken(),
      expiresAt: new Date(Date.now() + DEVICE_TTL_MS),
    };
    await this.prisma.db.trustedDevice.create({
      data: {
        userId: actor.userId,
        tokenHash: sha256(device.token),
        expiresAt: device.expiresAt,
        ip: ctx?.ip ?? null,
        userAgent: ctx?.userAgent ?? null,
      },
    });
    return device;
  }

  private async recordLogin(
    organizationId: string,
    userId: string,
    sessionId: string,
    method: string,
  ): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
      await this.audit.recordIn(tx, {
        organizationId,
        action: 'auth.login',
        actorId: userId,
        entityType: 'session',
        entityId: sessionId,
        metadata: { method },
      });
    });
  }

  // ───────────── New device: authenticator code (mfa_pending → active) ─────────────

  async verifyTotpLogin(
    actor: StaffActor,
    code: string,
  ): Promise<{ tokens: IssuedTokens; device: IssuedDevice }> {
    if (actor.stage !== 'mfa_pending')
      throw Problem.conflict('This step is not needed for your session.');
    await this.checkTotp(actor, code);
    return this.completeLogin(actor, 'totp');
  }

  private async completeLogin(
    actor: StaffActor,
    method: string,
  ): Promise<{ tokens: IssuedTokens; device: IssuedDevice }> {
    const tokens = await this.sessions.promote(actor.sessionId);
    const device = await this.trustDevice(actor);
    await this.recordLogin(actor.organizationId, actor.userId, actor.sessionId, method);
    return { tokens, device };
  }

  /** Verify a TOTP code with replay protection; throws on failure. */
  private async checkTotp(actor: StaffActor, code: string): Promise<void> {
    const totp = await this.prisma.db.mfaTotp.findUnique({ where: { userId: actor.userId } });
    if (!totp?.confirmedAt)
      throw Problem.conflict('Google Authenticator is not set up for this account.');
    const secret = this.crypto.decrypt(totp.secretEnc, totpContext(actor.userId));
    const step = verifyTotp(secret, code, { lastUsedStep: totp.lastUsedStep });
    if (step === null) {
      await this.audit.record({
        organizationId: actor.organizationId,
        action: 'auth.mfa_failed',
        actorId: actor.userId,
        outcome: 'failure',
        metadata: { method: 'totp' },
      });
      throw Problem.unauthenticated(
        'That code is not valid. Check Google Authenticator and try again.',
      );
    }
    const updated = await this.prisma.db.mfaTotp.updateMany({
      where: { userId: actor.userId, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
      data: { lastUsedStep: step },
    });
    if (updated.count !== 1)
      throw Problem.unauthenticated('That code was already used. Wait for the next one.');
  }

  // ───────────── First sign-in: set up Google Authenticator ─────────────

  async startTotpEnrollment(
    actor: StaffActor,
  ): Promise<{ otpauthUrl: string; secretBase32: string }> {
    const existing = await this.prisma.db.mfaTotp.findUnique({ where: { userId: actor.userId } });
    if (existing?.confirmedAt)
      throw Problem.conflict(
        'Google Authenticator is already set up. Ask an administrator to reset it.',
      );
    const secret = generateTotpSecret();
    const secretEnc = this.crypto.encrypt(secret, totpContext(actor.userId));
    await this.prisma.db.mfaTotp.upsert({
      where: { userId: actor.userId },
      update: { secretEnc, confirmedAt: null, lastUsedStep: null },
      create: { userId: actor.userId, secretEnc },
    });
    return {
      otpauthUrl: otpauthUrl(secret, actor.email, this.env.TOTP_ISSUER),
      secretBase32: secret,
    };
  }

  async confirmTotpEnrollment(
    actor: StaffActor,
    code: string,
  ): Promise<{ tokens: IssuedTokens; device: IssuedDevice }> {
    const totp = await this.prisma.db.mfaTotp.findUnique({ where: { userId: actor.userId } });
    if (!totp || totp.confirmedAt)
      throw Problem.conflict('Start setting up Google Authenticator first.');
    const secret = this.crypto.decrypt(totp.secretEnc, totpContext(actor.userId));
    const step = verifyTotp(secret, code);
    if (step === null)
      throw Problem.validation([
        {
          path: 'code',
          message: 'That code is not valid. Check the time on your phone and try again.',
        },
      ]);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.mfaTotp.update({
        where: { userId: actor.userId },
        data: { confirmedAt: new Date(), lastUsedStep: step },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'mfa.totp_enrolled',
        actorId: actor.userId,
        entityType: 'user',
        entityId: actor.userId,
      });
    });
    return this.completeLogin(actor, 'enrollment');
  }

  // ───────────── Trusted devices ─────────────

  async listDevices(actor: StaffActor, currentToken: string | undefined): Promise<TrustedDevice[]> {
    const currentHash = currentToken ? sha256(currentToken) : null;
    const rows = await this.prisma.db.trustedDevice.findMany({
      where: { userId: actor.userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
    });
    return rows.map((d) => ({
      id: d.id,
      createdAt: d.createdAt.toISOString(),
      lastUsedAt: d.lastUsedAt.toISOString(),
      ip: d.ip,
      userAgent: d.userAgent,
      current: d.tokenHash === currentHash,
    }));
  }

  async forgetDevice(actor: StaffActor, deviceId: string): Promise<void> {
    const r = await this.prisma.db.trustedDevice.updateMany({
      where: { id: deviceId, userId: actor.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (r.count !== 1) throw Problem.notFound();
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'auth.device_forgotten',
      actorId: actor.userId,
      entityType: 'trusted_device',
      entityId: deviceId,
    });
  }

  // ───────────── Invitations ─────────────

  async acceptInvite(token: string, password: string): Promise<void> {
    const invite = await this.prisma.db.userInvite.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true },
    });
    if (
      !invite ||
      invite.acceptedAt ||
      invite.expiresAt.getTime() < Date.now() ||
      invite.user.status !== 'invited'
    ) {
      throw Problem.notFound('This invitation link is invalid or has expired. Ask for a new one.');
    }
    const local = signInName(invite.user);
    if (local.length >= 4 && password.toLowerCase().includes(local.toLowerCase())) {
      throw Problem.validation([
        { path: 'password', message: 'Your password must not contain your email name.' },
      ]);
    }
    const passwordHash = await hashPassword(password);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: invite.userId },
        data: { passwordHash, status: 'active' },
      });
      await tx.userInvite.update({ where: { id: invite.id }, data: { acceptedAt: new Date() } });
      await this.audit.recordIn(tx, {
        organizationId: invite.user.organizationId,
        action: 'user.invite_accepted',
        actorId: invite.userId,
        entityType: 'user',
        entityId: invite.userId,
      });
    });
  }

  // ───────────── Self ─────────────

  /**
   * Replace the signed-in user's password. Signs out their other sessions; this one stays.
   * Also how an account created with a one-time password is unlocked.
   */
  async changePassword(actor: StaffActor, current: string, next: string): Promise<void> {
    const user = await this.prisma.db.user.findUniqueOrThrow({ where: { id: actor.userId } });
    if (!user.passwordHash || !(await verifyPassword(user.passwordHash, current))) {
      await this.audit.record({
        organizationId: actor.organizationId,
        action: 'auth.password_change_failed',
        actorId: actor.userId,
        entityType: 'user',
        entityId: actor.userId,
        outcome: 'denied',
      });
      throw Problem.validation([
        { path: 'currentPassword', message: 'Your current password is not correct.' },
      ]);
    }
    if (current === next)
      throw Problem.validation([
        { path: 'newPassword', message: 'Choose a password different from the current one.' },
      ]);
    const local = signInName(user);
    if (local.length >= 4 && next.toLowerCase().includes(local.toLowerCase()))
      throw Problem.validation([
        { path: 'newPassword', message: 'Your password must not contain your email name.' },
      ]);
    const passwordHash = await hashPassword(next);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash, passwordMustChange: false, failedLoginCount: 0 },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'auth.password_changed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'user',
        entityId: actor.userId,
      });
    });
    await this.sessions.revokeAllForUser(user.id, 'password_changed', actor.sessionId);
  }

  async me(actor: StaffActor): Promise<MeResponse> {
    const user = await this.prisma.db.user.findUniqueOrThrow({
      where: { id: actor.userId },
      include: { totp: { select: { confirmedAt: true } } },
    });
    return {
      id: user.id,
      email: user.email ?? user.loginId ?? '',
      displayName: user.displayName,
      roles: actor.roles,
      level: actor.level,
      permissions: ALL_PERMISSION_KEYS.filter((k) => authorize(actor, k).allowed),
      mfa: { totp: Boolean(user.totp?.confirmedAt) },
      authenticatorRequired: await this.authenticatorRequired(actor.organizationId),
      passwordMustChange: user.passwordMustChange,
      preferences: {
        locale: user.locale === 'ar' ? 'ar' : 'en',
        theme: user.theme,
        colorTheme:
          (['classic-green', 'green-gold', 'emerald-amber', 'teal-coral'] as const).find(
            (t) => t === user.colorTheme,
          ) ?? 'classic-green',
        fontScale: user.fontScale,
        timezone: user.timezone,
      },
      impersonatedBy: actor.impersonatorId,
    };
  }

  async updatePreferences(actor: StaffActor, prefs: Partial<Preferences>): Promise<void> {
    await this.prisma.db.user.update({ where: { id: actor.userId }, data: prefs });
  }

  async listSessions(actor: StaffActor): Promise<SessionSummary[]> {
    const rows = await this.prisma.db.session.findMany({
      where: {
        userId: actor.userId,
        revokedAt: null,
        stage: 'active',
        expiresAt: { gt: new Date() },
      },
      orderBy: { lastSeenAt: 'desc' },
    });
    return rows.map((s) => ({
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      lastSeenAt: s.lastSeenAt.toISOString(),
      ip: s.ip,
      userAgent: s.userAgent,
      current: s.id === actor.sessionId,
    }));
  }

  async revokeSession(actor: StaffActor, sessionId: string): Promise<void> {
    const r = await this.prisma.db.session.updateMany({
      where: { id: sessionId, userId: actor.userId, revokedAt: null },
      data: { revokedAt: new Date(), revokeReason: 'user_revoked' },
    });
    if (r.count !== 1) throw Problem.notFound();
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'auth.session_revoked',
      actorId: actor.userId,
      entityType: 'session',
      entityId: sessionId,
    });
  }

  async logout(actor: StaffActor): Promise<void> {
    await this.sessions.revoke(actor.sessionId, 'logout');
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'auth.logout',
      actorId: actor.userId,
      entityType: 'session',
      entityId: actor.sessionId,
    });
  }
}

/** The part of someone's sign-in name a password must not contain. */
function signInName(user: { email: string | null; loginId: string | null }): string {
  return user.email ? (user.email.split('@')[0] ?? '') : (user.loginId ?? '');
}
