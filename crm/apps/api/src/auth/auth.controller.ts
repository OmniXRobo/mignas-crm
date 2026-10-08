import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  changePasswordSchema,
  loginRequestSchema,
  passwordSchema,
  totpVerifyRequestSchema,
  updatePreferencesSchema,
  type LoginResponse,
  type MeResponse,
  type SessionSummary,
  type TrustedDevice,
} from '@flydesk/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ENV, type Env } from '../config/env.js';
import { clearAuthCookies, COOKIE, setAuthCookies, setDeviceCookie } from '../common/cookies.js';
import { Problem } from '../common/problem.js';
import { ApiZodBody, ZodBody } from '../common/zod.js';
import { AuthService, type IssuedDevice } from './auth.service.js';
import { AllowStages, AllowWithOneTimePassword, Public, Staff } from './decorators.js';
import type { StaffActor } from './principal.js';
import { type IssuedTokens, SessionService } from './session.service.js';

const STRICT = { default: { limit: 10, ttl: 60_000 } };

const inviteAcceptSchema = z.object({
  token: z.string().min(20).max(200),
  password: passwordSchema,
});

const cookie = (req: Request, name: string): string | undefined =>
  (req.cookies as Record<string, string | undefined>)[name];

@ApiTags('auth')
@AllowWithOneTimePassword()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private setCookies(res: Response, tokens: IssuedTokens, device?: IssuedDevice | null): void {
    setAuthCookies(res, 'staff', tokens, this.env.COOKIE_SECURE);
    if (device) setDeviceCookie(res, device, this.env.COOKIE_SECURE);
  }

  @Public()
  @Throttle(STRICT)
  @Post('login')
  @HttpCode(200)
  @ApiZodBody(loginRequestSchema)
  async login(
    @ZodBody(loginRequestSchema) body: z.infer<typeof loginRequestSchema>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LoginResponse> {
    const { result, tokens, device } = await this.auth.login(
      body.email,
      body.password,
      cookie(req, COOKIE.trustedDevice),
    );
    this.setCookies(res, tokens, device);
    return result;
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(204)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const token = cookie(req, COOKIE.staffRefresh);
    if (!token) throw Problem.unauthenticated();
    try {
      this.setCookies(res, await this.sessions.refresh(token, 'staff'));
    } catch (e) {
      if (e instanceof Problem && e.getStatus() === 401)
        clearAuthCookies(res, 'staff', this.env.COOKIE_SECURE);
      throw e;
    }
  }

  /** Signs out this browser. It stays trusted, so the next sign-in needs only the password. */
  @AllowStages('active', 'mfa_pending', 'enroll_pending')
  @Post('logout')
  @HttpCode(204)
  async logout(
    @Staff() actor: StaffActor,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.auth.logout(actor);
    clearAuthCookies(res, 'staff', this.env.COOKIE_SECURE);
  }

  @Get('me')
  me(@Staff() actor: StaffActor): Promise<MeResponse> {
    return this.auth.me(actor);
  }

  /** Lets the login screen resume at the right step after a reload. */
  @AllowStages('mfa_pending', 'enroll_pending', 'active')
  @Get('state')
  state(@Staff() actor: StaffActor): { stage: StaffActor['stage']; email: string } {
    return { stage: actor.stage, email: actor.email };
  }

  @Patch('me/preferences')
  @HttpCode(204)
  @ApiZodBody(updatePreferencesSchema)
  async preferences(
    @Staff() actor: StaffActor,
    @ZodBody(updatePreferencesSchema) body: z.infer<typeof updatePreferencesSchema>,
  ): Promise<void> {
    await this.auth.updatePreferences(actor, body);
  }

  // New device: enter the code once

  @AllowStages('mfa_pending')
  @Throttle(STRICT)
  @Post('mfa/totp/verify')
  @HttpCode(204)
  @ApiZodBody(totpVerifyRequestSchema)
  async verifyTotp(
    @Staff() actor: StaffActor,
    @ZodBody(totpVerifyRequestSchema) body: z.infer<typeof totpVerifyRequestSchema>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const { tokens, device } = await this.auth.verifyTotpLogin(actor, body.code);
    this.setCookies(res, tokens, device);
  }

  // First sign-in: set up Google Authenticator

  @AllowStages('enroll_pending')
  @Post('mfa/totp/setup')
  @HttpCode(200)
  totpSetup(@Staff() actor: StaffActor): Promise<{ otpauthUrl: string; secretBase32: string }> {
    return this.auth.startTotpEnrollment(actor);
  }

  @AllowStages('enroll_pending')
  @Throttle(STRICT)
  @Post('mfa/totp/confirm')
  @HttpCode(204)
  @ApiZodBody(totpVerifyRequestSchema)
  async totpConfirm(
    @Staff() actor: StaffActor,
    @ZodBody(totpVerifyRequestSchema) body: z.infer<typeof totpVerifyRequestSchema>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    const { tokens, device } = await this.auth.confirmTotpEnrollment(actor, body.code);
    this.setCookies(res, tokens, device);
  }

  // Trusted devices and sessions

  @Get('devices')
  devices(@Staff() actor: StaffActor, @Req() req: Request): Promise<TrustedDevice[]> {
    return this.auth.listDevices(actor, cookie(req, COOKIE.trustedDevice));
  }

  @Delete('devices/:id')
  @HttpCode(204)
  async forgetDevice(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.auth.forgetDevice(actor, id);
  }

  @Get('sessions')
  sessionsList(@Staff() actor: StaffActor): Promise<SessionSummary[]> {
    return this.auth.listSessions(actor);
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  async revoke(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.auth.revokeSession(actor, id);
  }

  @Throttle(STRICT)
  @Post('password')
  @HttpCode(204)
  @ApiZodBody(changePasswordSchema)
  async changePassword(
    @Staff() actor: StaffActor,
    @ZodBody(changePasswordSchema) body: z.infer<typeof changePasswordSchema>,
  ): Promise<void> {
    await this.auth.changePassword(actor, body.currentPassword, body.newPassword);
  }

  // Invitations

  @Public()
  @Throttle(STRICT)
  @Post('invite/accept')
  @HttpCode(204)
  async acceptInvite(
    @ZodBody(inviteAcceptSchema) body: z.infer<typeof inviteAcceptSchema>,
  ): Promise<void> {
    await this.auth.acceptInvite(body.token, body.password);
  }
}
