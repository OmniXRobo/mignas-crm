import { Controller, Get, HttpCode } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/decorators.js';
import { Problem } from '../common/problem.js';
import { OrganizationContext } from '../prisma/organization.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

@ApiTags('health')
@SkipThrottle()
@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly org: OrganizationContext,
  ) {}

  /** Liveness: the process is up. */
  @Get()
  @HttpCode(200)
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /**
   * Readiness: database reachable and seeded. Used by the deploy health check before switching
   * traffic.
   */
  @Get('ready')
  async ready(): Promise<{ status: 'ok'; database: 'ok' }> {
    try {
      await this.prisma.db.$queryRaw`SELECT 1`;
    } catch {
      throw Problem.notConfigured('Database is not reachable.');
    }
    if (!(await this.org.find()))
      throw Problem.notConfigured('Database has no organization yet. Run the seed.');
    return { status: 'ok', database: 'ok' };
  }
}
