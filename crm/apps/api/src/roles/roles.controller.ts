import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FOUNDER_LEVEL, seesFounders } from '../users/founder-privacy.js';

export interface RoleView {
  id: string;
  key: string;
  name: string;
  level: number;
  department: string | null;
  hrDomain: boolean;
  system: boolean;
  userCount: number;
  permissions: { key: string; scope: string; approval: boolean }[];
}

@ApiTags('roles')
@Controller('roles')
export class RolesController {
  constructor(private readonly prisma: PrismaService) {}

  @Can('role.read')
  @Get()
  async list(@Staff() actor: StaffActor): Promise<RoleView[]> {
    const roles = await this.prisma.db.role.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(seesFounders(actor) ? {} : { level: { not: FOUNDER_LEVEL } }),
      },
      include: { permissions: true, _count: { select: { users: true } } },
      orderBy: [{ level: 'asc' }, { name: 'asc' }],
    });
    return roles.map((r) => ({
      id: r.id,
      key: r.key,
      name: r.name,
      level: r.level,
      department: r.departmentKey,
      hrDomain: r.hrDomain,
      system: r.system,
      userCount: r._count.users,
      permissions: r.permissions
        .map((p) => ({
          key: p.permissionKey,
          scope: p.scope,
          approval: p.approval,
        }))
        .sort((a, b) => a.key.localeCompare(b.key)),
    }));
  }
}
