import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type ApiAccess, authorize, type ModuleKey, type PermissionKey } from '@flydesk/shared';
import type { Request } from 'express';
import { AuditService } from '../audit/audit.service.js';
import { COOKIE } from '../common/cookies.js';
import { Problem } from '../common/problem.js';
import { ModulesService } from '../prisma/modules.service.js';
import { OrganizationContext } from '../prisma/organization.service.js';
import { ApiKeyAuthService } from './api-key-auth.service.js';
import {
  ALLOWED_STAGES,
  API_KEY_ACCESS,
  IS_PORTAL,
  IS_PUBLIC,
  PASSWORD_CHANGE_OK,
  REQUIRED_MODULE,
  REQUIRED_PERMISSION,
} from './decorators.js';
import type { StaffActor } from './principal.js';
import { SessionService } from './session.service.js';

/**
 * Global guard. Every route is staff-authenticated with an active (MFA-complete) session unless
 * marked @Public, @PortalAuth, @ApiKeyAuth or @AllowStages. @Can adds a permission check.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly modules: ModulesService,
    private readonly org: OrganizationContext,
    private readonly apiKeys: ApiKeyAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const module = this.reflector.getAllAndOverride<ModuleKey | undefined>(
      REQUIRED_MODULE,
      targets,
    );
    if (module) {
      // A switched-off module's routes do not exist (ADR 0036), for staff, clients and the public.
      const organizationId = await this.org.find();
      if (!organizationId || !(await this.modules.enabled(organizationId, module)))
        throw Problem.notFound();
    }
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const req = context.switchToHttp().getRequest<Request>();
    const access = this.reflector.get<ApiAccess | 'any' | undefined>(
      API_KEY_ACCESS,
      context.getHandler(),
    );
    if (access) {
      const { actor, identity } = await this.apiKeys.authenticate(req);
      if (access !== 'any' && !identity.access.includes(access))
        throw Problem.forbidden(`This API key does not have ${access} access.`);
      req.staff = actor;
      req.apiKey = identity;
      return true;
    }
    const cookies = req.cookies as Record<string, string | undefined>;

    if (this.reflector.getAllAndOverride<boolean>(IS_PORTAL, targets)) {
      const token = cookies[COOKIE.portalAccess];
      const portal = token ? await this.sessions.authenticatePortal(token) : null;
      if (!portal) throw Problem.unauthenticated();
      req.portal = portal;
      return true;
    }

    const token = cookies[COOKIE.staffAccess];
    const staff = token ? await this.sessions.authenticateStaff(token) : null;
    if (!staff) throw Problem.unauthenticated();
    req.staff = staff;

    const stages = this.reflector.get<StaffActor['stage'][] | undefined>(
      ALLOWED_STAGES,
      context.getHandler(),
    ) ?? ['active'];
    if (!stages.includes(staff.stage)) {
      throw new Problem(
        'mfaRequired',
        401,
        staff.stage === 'enroll_pending'
          ? 'Set up Google Authenticator to continue.'
          : 'Enter the code from Google Authenticator to continue.',
      );
    }

    if (
      staff.passwordMustChange &&
      !this.reflector.getAllAndOverride<boolean>(PASSWORD_CHANGE_OK, targets)
    )
      throw new Problem('passwordChangeRequired', 403);

    const key = this.reflector.get<PermissionKey | undefined>(
      REQUIRED_PERMISSION,
      context.getHandler(),
    );
    if (!key) return true;
    const decision = authorize(staff, key);
    if (!decision.allowed) {
      void this.audit
        .record({
          organizationId: staff.organizationId,
          action: 'authz.denied',
          actorId: staff.userId,
          impersonatorId: staff.impersonatorId,
          outcome: 'denied',
          metadata: { permission: key, reason: decision.reason, path: req.path },
        })
        .catch(() => undefined);
      throw Problem.forbidden();
    }
    return true;
  }
}
