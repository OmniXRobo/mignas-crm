import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@flydesk/db';
import { AuditService } from '../audit/audit.service.js';
import { type IssuedTokens, SessionService } from '../auth/session.service.js';
import { newNumericCode, safeEqualHex, sha256 } from '../auth/tokens.js';
import { Problem } from '../common/problem.js';
import { MailService } from '../mail/mail.service.js';
import { OrganizationContext } from '../prisma/organization.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const OTP_TTL_MS = 10 * 60_000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_PER_WINDOW = 3;
const OTP_WINDOW_MS = 15 * 60_000;

const otpHash = (organizationId: string, email: string, code: string): string =>
  sha256(`${organizationId}:${email}:${code}`);

/** Passwordless email sign-in for clients (L4). WhatsApp OTP joins once the WhatsApp channel is live. */
@Injectable()
export class PortalService {
  private readonly logger = new Logger('PortalService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly org: OrganizationContext,
  ) {}

  /**
   * Always resolves the same way whether or not the email has an account, so the response never
   * reveals who is a client. Only fails loudly when email sending is not configured at all.
   */
  async requestOtp(email: string): Promise<void> {
    if (!this.mail.configured)
      throw Problem.notConfigured(
        'Sign-in by email is not available yet. Please contact OmniX Global Ai on WhatsApp.',
      );
    const organizationId = await this.org.defaultOrganizationId();
    const account = await this.prisma.db.portalAccount.findUnique({
      where: { organizationId_email: { organizationId, email } },
    });
    if (!account || account.status !== 'active') return;
    const recent = await this.prisma.db.portalOtp.count({
      where: { organizationId, email, createdAt: { gt: new Date(Date.now() - OTP_WINDOW_MS) } },
    });
    if (recent >= OTP_MAX_PER_WINDOW) return;

    const code = newNumericCode();
    await this.prisma.db.portalOtp.create({
      data: {
        organizationId,
        email,
        codeHash: otpHash(organizationId, email, code),
        expiresAt: new Date(Date.now() + OTP_TTL_MS),
      },
    });
    try {
      await this.mail.send({
        to: email,
        subject: `${code} is your OmniX Global Ai sign-in code`,
        text: `Your OmniX Global Ai sign-in code is ${code}.\nIt expires in 10 minutes. If you did not ask for it, you can ignore this email.\n`,
      });
    } catch (e) {
      this.logger.error(`OTP email failed: ${(e as Error).message}`);
    }
  }

  async verifyOtp(email: string, code: string): Promise<IssuedTokens> {
    const organizationId = await this.org.defaultOrganizationId();
    const otp = await this.prisma.db.portalOtp.findFirst({
      where: { organizationId, email, consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    const invalid = Problem.unauthenticated(
      'That code is not valid or has expired. Request a new one.',
    );
    if (!otp || otp.attempts >= OTP_MAX_ATTEMPTS) throw invalid;
    if (!safeEqualHex(otp.codeHash, otpHash(organizationId, email, code))) {
      await this.prisma.db.portalOtp.update({
        where: { id: otp.id },
        data: { attempts: { increment: 1 } },
      });
      throw invalid;
    }
    const consumed = await this.prisma.db.portalOtp.updateMany({
      where: { id: otp.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) throw invalid;
    const account = await this.prisma.db.portalAccount.findUnique({
      where: { organizationId_email: { organizationId, email } },
    });
    if (!account || account.status !== 'active') throw invalid;

    const tokens = await this.sessions.createPortalSession(account.id);
    await this.prisma.db.portalAccount.update({
      where: { id: account.id },
      data: { lastLoginAt: new Date() },
    });
    await this.audit.record({
      organizationId,
      action: 'portal.login',
      actorType: 'client',
      actorId: account.id,
      entityType: 'session',
      entityId: tokens.sessionId,
    });
    return tokens;
  }

  /**
   * Self sign-up (ADR 0031): creates the client's account and sends the sign-in code. The answer is
   * the same whether or not the email was already registered, so it never reveals who is a client.
   * The account joins the client's WhatsApp contact when the phone number matches one.
   */
  async signup(input: {
    email: string;
    displayName: string;
    phone: string;
    country: string | null;
    locale: 'en' | 'ar';
  }): Promise<void> {
    if (!this.mail.configured)
      throw Problem.notConfigured(
        'Sign-up by email is not available yet. Please contact OmniX Global Ai on WhatsApp.',
      );
    const organizationId = await this.org.defaultOrganizationId();
    const existing = await this.prisma.db.portalAccount.findUnique({
      where: { organizationId_email: { organizationId, email: input.email } },
    });
    if (!existing) {
      const identity = await this.prisma.db.contactIdentity.findFirst({
        where: { organizationId, phoneE164: input.phone },
        select: { contactId: true },
      });
      const contactTaken = identity
        ? await this.prisma.db.portalAccount.findUnique({
            where: { contactId: identity.contactId },
            select: { id: true },
          })
        : null;
      try {
        await this.prisma.db.$transaction(async (tx) => {
          const account = await tx.portalAccount.create({
            data: {
              organizationId,
              email: input.email,
              displayName: input.displayName,
              phoneE164: input.phone,
              country: input.country,
              locale: input.locale,
              contactId: identity && !contactTaken ? identity.contactId : null,
            },
          });
          await this.audit.recordIn(tx, {
            organizationId,
            action: 'portal.signed_up',
            actorType: 'client',
            actorId: account.id,
            entityType: 'portal_account',
            entityId: account.id,
            diff: { email: input.email, phone: input.phone, country: input.country },
          });
        });
      } catch (e) {
        // Two sign-ups racing for the same email: the other one made the account.
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      }
    }
    await this.requestOtp(input.email);
  }
}
