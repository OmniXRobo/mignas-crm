import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { ApiAccess, ModuleKey, PermissionKey } from '@flydesk/shared';
import type { Request } from 'express';
import type { PortalActor, StaffActor } from './principal.js';

export const IS_PUBLIC = 'fd:public';
export const IS_PORTAL = 'fd:portal';
export const ALLOWED_STAGES = 'fd:stages';
export const REQUIRED_PERMISSION = 'fd:permission';
export const PASSWORD_CHANGE_OK = 'fd:password-change-ok';
export const REQUIRED_MODULE = 'fd:module';
export const API_KEY_ACCESS = 'fd:api-key-access';

/** No authentication. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);

/** Client-portal session (L4) instead of a staff session. */
export const PortalAuth = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PORTAL, true);

/**
 * A connected app's API key instead of a staff session (ADR 0072); cookies are ignored. The key
 * must hold `access`, or any key will do when it is left out.
 */
export const ApiKeyAuth = (access?: ApiAccess): MethodDecorator =>
  SetMetadata(API_KEY_ACCESS, access ?? 'any');

/** Allow a staff session that has not finished MFA (defaults to active only). */
export const AllowStages = (...stages: StaffActor['stage'][]): MethodDecorator =>
  SetMetadata(ALLOWED_STAGES, stages);

/** Reachable while the user must still replace a one-time password (the auth routes). */
export const AllowWithOneTimePassword = (): MethodDecorator & ClassDecorator =>
  SetMetadata(PASSWORD_CHANGE_OK, true);

/** The route exists only while this optional business module is switched on (ADR 0036). */
export const RequiresModule = (key: ModuleKey): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_MODULE, key);

/** Require a permission. Record-level scope checks happen in the service with `authorize`. */
export const Can = (key: PermissionKey): MethodDecorator => SetMetadata(REQUIRED_PERMISSION, key);

export const Staff = createParamDecorator((_: unknown, ctx: ExecutionContext): StaffActor => {
  const req = ctx.switchToHttp().getRequest<Request>();
  if (!req.staff) throw new Error('Staff principal missing: route is not staff-authenticated');
  return req.staff;
});

export const Client = createParamDecorator((_: unknown, ctx: ExecutionContext): PortalActor => {
  const req = ctx.switchToHttp().getRequest<Request>();
  if (!req.portal) throw new Error('Portal principal missing: route is not portal-authenticated');
  return req.portal;
});
