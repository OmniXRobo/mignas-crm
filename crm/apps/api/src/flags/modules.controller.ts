import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { MODULE_KEYS, type ModuleKey } from '@flydesk/shared';
import { Public } from '../auth/decorators.js';
import { ModulesService } from '../prisma/modules.service.js';
import { OrganizationContext } from '../prisma/organization.service.js';

/**
 * Which optional modules are on (ADR 0036). Public, because the client portal's sign-in page
 * needs it before anyone signs in; it reveals only module names.
 */
@ApiTags('feature-flags')
@Controller('modules')
export class ModulesController {
  constructor(
    private readonly modules: ModulesService,
    private readonly org: OrganizationContext,
  ) {}

  @Public()
  @Get()
  async list(): Promise<{ enabled: ModuleKey[] }> {
    const organizationId = await this.org.find();
    if (!organizationId) return { enabled: [] };
    const off = await this.modules.disabled(organizationId);
    return { enabled: MODULE_KEYS.filter((m) => !off.includes(m)) };
  }
}
