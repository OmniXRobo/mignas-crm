import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  emailSchema,
  portalOtpRequestSchema,
  portalOtpVerifySchema,
  portalSignupSchema,
} from '@flydesk/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Can, Client, PortalAuth, Public, RequiresModule, Staff } from '../auth/decorators.js';
import type { PortalActor, StaffActor } from '../auth/principal.js';
import { SessionService } from '../auth/session.service.js';
import { ENV, type Env } from '../config/env.js';
import { clearAuthCookies, COOKIE, setAuthCookies } from '../common/cookies.js';
import { Problem } from '../common/problem.js';
import { ZodPipe } from '../common/zod.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PortalService } from './portal.service.js';

const STRICT = { default: { limit: 5, ttl: 15 * 60_000 } };
const createAccountSchema = z.object({
  email: emailSchema,
  displayName: z.string().trim().min(2).max(120),
  locale: z.enum(['en', 'ar']).default('en'),
});

@ApiTags('portal')
@RequiresModule('ea_store')
@Controller('portal')
export class PortalController {
  constructor(
    private readonly portal: PortalService,
    private readonly sessions: SessionService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Throttle(STRICT)
  @Post('auth/otp')
  @HttpCode(202)
  async requestOtp(
    @Body(new ZodPipe(portalOtpRequestSchema)) body: z.infer<typeof portalOtpRequestSchema>,
  ): Promise<{ sent: true }> {
    await this.portal.requestOtp(body.email);
    return { sent: true };
  }

  /** New clients register themselves, then sign in with the code emailed to them. */
  @Public()
  @Throttle(STRICT)
  @Post('auth/signup')
  @HttpCode(202)
  async signup(
    @Body(new ZodPipe(portalSignupSchema)) body: z.output<typeof portalSignupSchema>,
  ): Promise<{ sent: true }> {
    await this.portal.signup(body);
    return { sent: true };
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 15 * 60_000 } })
  @Post('auth/otp/verify')
  @HttpCode(204)
  async verifyOtp(
    @Body(new ZodPipe(portalOtpVerifySchema)) body: z.infer<typeof portalOtpVerifySchema>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    setAuthCookies(
      res,
      'portal',
      await this.portal.verifyOtp(body.email, body.code),
      this.env.COOKIE_SECURE,
    );
  }

  @Public()
  @Post('auth/refresh')
  @HttpCode(204)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const token = (req.cookies as Record<string, string | undefined>)[COOKIE.portalRefresh];
    if (!token) throw Problem.unauthenticated();
    setAuthCookies(
      res,
      'portal',
      await this.sessions.refresh(token, 'client'),
      this.env.COOKIE_SECURE,
    );
  }

  @PortalAuth()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(
    @Client() client: PortalActor,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.sessions.revoke(client.sessionId, 'logout');
    clearAuthCookies(res, 'portal', this.env.COOKIE_SECURE);
  }

  @PortalAuth()
  @Get('me')
  me(@Client() client: PortalActor): { id: string; email: string; displayName: string } {
    return { id: client.portalAccountId, email: client.email, displayName: client.displayName };
  }

  /** Staff create a client's portal login (linked to the contact record once Contacts ships). */
  @Can('contact.update')
  @Post('accounts')
  async createAccount(
    @Staff() actor: StaffActor,
    @Body(new ZodPipe(createAccountSchema)) body: z.infer<typeof createAccountSchema>,
  ): Promise<{ id: string }> {
    return this.prisma.db.$transaction(async (tx) => {
      const exists = await tx.portalAccount.findUnique({
        where: {
          organizationId_email: { organizationId: actor.organizationId, email: body.email },
        },
      });
      if (exists) throw Problem.conflict('This client already has a portal login.');
      const account = await tx.portalAccount.create({
        data: {
          organizationId: actor.organizationId,
          email: body.email,
          displayName: body.displayName,
          locale: body.locale,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'portal.account_created',
        actorId: actor.userId,
        entityType: 'portal_account',
        entityId: account.id,
        diff: { email: body.email },
      });
      return { id: account.id };
    });
  }
}
