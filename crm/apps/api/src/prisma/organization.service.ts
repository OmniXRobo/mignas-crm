import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Problem } from '../common/problem.js';
import { PrismaService } from './prisma.service.js';

/**
 * OmniX Global Ai is a single organization today (multi-tenant ready). Public endpoints such as portal
 * login use the first seeded organization. Resolved lazily and cached once found, so the API still
 * boots (and reports "not ready") on a database that has not been seeded yet.
 */
@Injectable()
export class OrganizationContext implements OnApplicationBootstrap {
  private readonly logger = new Logger(OrganizationContext.name);
  private id: string | undefined;

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!(await this.find()))
      this.logger.warn('No organization found. Run the seed (`pnpm db:seed`) before signing in.');
  }

  /** The default organization id, or null while the database is unseeded. */
  async find(): Promise<string | null> {
    if (this.id) return this.id;
    const first = await this.prisma.db.organization.findFirst({
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    if (first) this.id = first.id;
    return first?.id ?? null;
  }

  /** The default organization id; a 503 "not configured" problem while the database is unseeded. */
  async defaultOrganizationId(): Promise<string> {
    const id = await this.find();
    if (!id) throw Problem.notConfigured('The system has not been set up yet.');
    return id;
  }
}
