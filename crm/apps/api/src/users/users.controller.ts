import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { emailSchema, loginIdSchema, passwordSchema } from '@flydesk/shared';
import { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodPipe } from '../common/zod.js';
import {
  type InviteOptions,
  type InviteResult,
  type UserListItem,
  UsersService,
} from './users.service.js';

const inviteSchema = z
  .object({
    /** One of email or loginId: staff can sign in with a staff ID and no email (ADR 0025). */
    email: emailSchema.optional(),
    loginId: loginIdSchema.optional(),
    displayName: z.string().trim().min(2).max(120),
    roleKeys: z.array(z.string().min(1)).min(1).max(5),
    departmentKey: z.string().min(1).optional(),
    /** "invite" emails a link; "password" makes a temporary password shown once (ADR 0023). */
    method: z.enum(['invite', 'password']).optional(),
    /** The creator's own choice of first password; generated when left out. */
    password: passwordSchema.optional(),
  })
  .refine((v) => Boolean(v.email) !== Boolean(v.loginId), {
    path: ['email'],
    message: 'Enter an email or a staff ID.',
  })
  .refine((v) => v.email || v.method !== 'invite', {
    path: ['method'],
    message: 'An invite link needs an email.',
  });
const offboardSchema = z.object({ reason: z.string().trim().min(3).max(500) });
const rolesSchema = z.object({ roleKeys: z.array(z.string().min(1)).min(1).max(5) });

@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Can('user.read')
  @Get()
  list(@Staff() actor: StaffActor): Promise<UserListItem[]> {
    return this.users.list(actor);
  }

  @Can('user.invite')
  @Get('invite-options')
  inviteOptions(@Staff() actor: StaffActor): Promise<InviteOptions> {
    return this.users.inviteOptions(actor);
  }

  @Can('user.invite')
  @Post()
  @ApiZodBody(inviteSchema)
  invite(
    @Staff() actor: StaffActor,
    @Body(new ZodPipe(inviteSchema)) body: z.infer<typeof inviteSchema>,
  ): Promise<InviteResult> {
    return this.users.invite(actor, body);
  }

  @Can('user.offboard')
  @Post(':id/offboard')
  @HttpCode(200)
  offboard(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(offboardSchema)) body: z.infer<typeof offboardSchema>,
  ): Promise<{ sessionsRevoked: number }> {
    return this.users.offboard(actor, id, body.reason);
  }

  @Can('user.offboard')
  @Post(':id/reset-authenticator')
  @HttpCode(204)
  async resetAuthenticator(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.users.resetAuthenticator(actor, id);
  }

  @Can('user.offboard')
  @Post(':id/temporary-password')
  @HttpCode(200)
  newTemporaryPassword(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<{ temporaryPassword: string }> {
    return this.users.newTemporaryPassword(actor, id);
  }

  @Can('role.manage')
  @Put(':id/roles')
  @HttpCode(204)
  async setRoles(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(rolesSchema)) body: z.infer<typeof rolesSchema>,
  ): Promise<void> {
    await this.users.setRoles(actor, id, body.roleKeys);
  }
}
