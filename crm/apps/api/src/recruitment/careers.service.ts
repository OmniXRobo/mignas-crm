import { Injectable } from '@nestjs/common';
import type { careersApplySchema, PublicJob } from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Problem } from '../common/problem.js';
import { OrganizationContext } from '../prisma/organization.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CandidateFilesService, type UploadedFileLike } from './candidate-files.service.js';

/**
 * The public careers page (ADR 0024): open jobs that HR chose to show, and an application form
 * that lands in Recruitment as a new candidate on that job's first stage, owned by the job's owner.
 * Nothing about staff, pipelines, counts or pay is ever returned.
 */
@Injectable()
export class CareersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly org: OrganizationContext,
    private readonly audit: AuditService,
    private readonly files: CandidateFilesService,
  ) {}

  private async where() {
    return {
      organizationId: await this.org.defaultOrganizationId(),
      status: 'open' as const,
      careersVisible: true,
    };
  }

  async jobs(): Promise<PublicJob[]> {
    const rows = await this.prisma.db.hrJob.findMany({
      where: await this.where(),
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return this.views(rows);
  }

  async job(id: string): Promise<PublicJob> {
    const row = await this.prisma.db.hrJob.findFirst({ where: { id, ...(await this.where()) } });
    if (!row) throw Problem.notFound();
    const [view] = await this.views([row]);
    if (!view) throw Problem.notFound();
    return view;
  }

  private async views(
    rows: {
      id: string;
      title: string;
      departmentId: string | null;
      location: string | null;
      employmentType: PublicJob['employmentType'];
      description: string | null;
      createdAt: Date;
    }[],
  ): Promise<PublicJob[]> {
    const ids = [...new Set(rows.flatMap((r) => (r.departmentId ? [r.departmentId] : [])))];
    const depts = ids.length
      ? await this.prisma.db.department.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(depts.map((d) => [d.id, d.name]));
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      department: r.departmentId ? (names.get(r.departmentId) ?? null) : null,
      location: r.location,
      employmentType: r.employmentType,
      description: r.description,
      postedAt: r.createdAt.toISOString(),
    }));
  }

  async apply(
    jobId: string,
    input: z.output<typeof careersApplySchema>,
    file: UploadedFileLike | undefined,
  ): Promise<void> {
    const job = await this.prisma.db.hrJob.findFirst({
      where: { id: jobId, ...(await this.where()) },
    });
    if (!job) throw Problem.notFound('This job is no longer open.');
    // A filled hidden field means a bot: answer as if it worked and keep nothing.
    if (input.website?.trim()) return;
    const checked = file ? await this.files.check(file) : null;
    const stage = job.stages[0] ?? 'applied';
    const candidate = await this.prisma.db.$transaction(async (tx) => {
      const c = await tx.hrCandidate.create({
        data: {
          organizationId: job.organizationId,
          fullName: input.fullName,
          email: input.email?.toLowerCase() ?? null,
          phoneE164: input.phone,
          nationality: input.nationality ?? null,
          currentLocation: input.currentLocation ?? null,
          uaeVisaStatus: input.uaeVisaStatus ?? null,
          source: 'website',
          tags: ['careers-page'],
          summary: input.message ?? null,
          ownerId: job.ownerId,
          createdBy: null,
        },
      });
      const app = await tx.hrApplication.create({
        data: {
          organizationId: job.organizationId,
          candidateId: c.id,
          jobId: job.id,
          stage,
          ownerId: job.ownerId,
          events: {
            create: { toStage: stage, actorId: null, note: 'Applied on the careers page' },
          },
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: job.organizationId,
        action: 'hr.careers_application_received',
        actorType: 'anonymous',
        entityType: 'hr_application',
        entityId: app.id,
        metadata: { candidateId: c.id, jobId: job.id, consent: true, withCv: Boolean(checked) },
      });
      return c;
    });
    if (!checked) return;
    const row = await this.files.put(job.organizationId, candidate.id, checked);
    await this.prisma.db.hrCandidateFile.create({
      data: {
        ...row,
        organizationId: job.organizationId,
        candidateId: candidate.id,
        kind: 'cv',
        uploadedBy: null,
      },
    });
  }
}
