import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import {
  type CandidateFileKind,
  type ApplicationCard,
  authorize,
  type CandidateDetail,
  candidateInputSchema,
  DEFAULT_STAGES,
  type InterviewView,
  interviewInputSchema,
  type JobSummary,
  type RecruitmentOptions,
  jobInputSchema,
  scopeFilter,
  scorecardInputSchema,
  type ScorecardView,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hiddenUserIds, MANAGEMENT, visibleUsers } from '../users/founder-privacy.js';

const SALARY_CONTEXT = 'hr_candidate.expected_salary';

type Person = { id: string; name: string } | null;

/**
 * Recruitment (HR domain). Who sees what:
 * - `candidate.read` with scope all (HR Manager, Owner, Founder) sees every job and candidate;
 *   a recruiter (scope own) sees candidates they own, or whose application or job they own.
 * - Job setup needs `candidate.update` with scope all.
 * - Interview panel members (anyone with `scorecard.submit`, e.g. a line manager) see only the
 *   interviews they sit on, with the candidate's name and the job, and submit their scorecard.
 * - Expected salary is shown only with `compensation.read`.
 */
@Injectable()
export class RecruitmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
  ) {}

  // ───────────── Access helpers ─────────────

  private readScope(actor: StaffActor): 'all' | 'own' {
    const f = scopeFilter(actor, 'candidate.read');
    if (!f) throw Problem.forbidden();
    return f.kind === 'all' ? 'all' : 'own';
  }

  private requireManageJobs(actor: StaffActor): void {
    if (scopeFilter(actor, 'candidate.update')?.kind !== 'all') throw Problem.forbidden();
  }

  /** Candidate filter for the actor's read scope (also used for their files). */
  candidateWhere(actor: StaffActor): Prisma.HrCandidateWhereInput {
    const base: Prisma.HrCandidateWhereInput = {
      organizationId: actor.organizationId,
      deletedAt: null,
    };
    if (this.readScope(actor) === 'all') return base;
    return {
      ...base,
      OR: [
        { ownerId: actor.userId },
        { applications: { some: { ownerId: actor.userId } } },
        { applications: { some: { job: { ownerId: actor.userId } } } },
      ],
    };
  }

  private applicationWhere(actor: StaffActor): Prisma.HrApplicationWhereInput {
    const base: Prisma.HrApplicationWhereInput = {
      organizationId: actor.organizationId,
      candidate: { deletedAt: null },
    };
    if (this.readScope(actor) === 'all') return base;
    return {
      ...base,
      OR: [
        { ownerId: actor.userId },
        { candidate: { ownerId: actor.userId } },
        { job: { ownerId: actor.userId } },
      ],
    };
  }

  async loadApplication(actor: StaffActor, id: string, write: boolean) {
    const app = await this.prisma.db.hrApplication.findFirst({
      where: { id, ...this.applicationWhere(actor) },
      include: { job: true, candidate: true },
    });
    if (!app) throw Problem.notFound();
    if (write && !authorize(actor, 'candidate.update', this.ownerRef(actor, app)).allowed)
      throw Problem.forbidden();
    return app;
  }

  private ownerRef(
    actor: StaffActor,
    app: { ownerId: string | null; candidate: { ownerId: string | null } },
  ) {
    return {
      organizationId: actor.organizationId,
      branchId: actor.branchId,
      // Scope "own" passes when the actor owns the application or the candidate.
      ownerId: app.ownerId === actor.userId ? app.ownerId : app.candidate.ownerId,
    };
  }

  /** Display names; a Founder shows as "Management" to everyone else (ADR 0015). */
  private async names(
    actor: StaffActor,
    ids: (string | null | undefined)[],
  ): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))];
    if (!unique.length) return new Map();
    const users = await this.prisma.db.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, displayName: true },
    });
    const hidden = new Set(await hiddenUserIds(this.prisma, actor));
    return new Map(users.map((u) => [u.id, hidden.has(u.id) ? MANAGEMENT : u.displayName]));
  }

  private person(names: Map<string, string>, id: string | null | undefined): Person {
    return id ? { id, name: names.get(id) ?? '' } : null;
  }

  private async departmentId(actor: StaffActor, key: string | undefined): Promise<string | null> {
    if (!key) return null;
    const dept = await this.prisma.db.department.findFirst({
      where: { organizationId: actor.organizationId, key },
      select: { id: true },
    });
    if (!dept)
      throw Problem.validation([{ path: 'departmentKey', message: 'Unknown department.' }]);
    return dept.id;
  }

  /** Owners and panel members must be active staff the actor may see (never a hidden Founder). */
  private async assertStaff(actor: StaffActor, ids: string[], path: string): Promise<void> {
    if (!ids.length) return;
    const found = await this.prisma.db.user.count({
      where: {
        id: { in: ids },
        organizationId: actor.organizationId,
        status: 'active',
        deletedAt: null,
        ...visibleUsers(actor),
      },
    });
    if (found !== new Set(ids).size)
      throw Problem.validation([{ path, message: 'Choose active staff members.' }]);
  }

  // ───────────── Staff pickers ─────────────

  async staffOptions(actor: StaffActor): Promise<{ id: string; name: string }[]> {
    this.readScope(actor);
    const users = await this.prisma.db.user.findMany({
      where: {
        organizationId: actor.organizationId,
        status: 'active',
        deletedAt: null,
        ...visibleUsers(actor),
      },
      select: { id: true, displayName: true },
      orderBy: { displayName: 'asc' },
      take: 500,
    });
    return users.map((u) => ({ id: u.id, name: u.displayName }));
  }

  /** What the recruitment screens need to draw their forms for this actor. */
  async options(actor: StaffActor): Promise<RecruitmentOptions> {
    this.readScope(actor);
    const departments = await this.prisma.db.department.findMany({
      where: { organizationId: actor.organizationId },
      select: { key: true, name: true },
      orderBy: { name: 'asc' },
    });
    return {
      departments,
      staff: await this.staffOptions(actor),
      canManageJobs: scopeFilter(actor, 'candidate.update')?.kind === 'all',
      canSeePay: authorize(actor, 'compensation.read').allowed,
    };
  }

  // ───────────── Jobs ─────────────

  async listJobs(actor: StaffActor): Promise<JobSummary[]> {
    const scope = this.readScope(actor);
    const jobs = await this.prisma.db.hrJob.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(scope === 'own'
          ? {
              OR: [
                { ownerId: actor.userId },
                { status: 'open' },
                { applications: { some: { ownerId: actor.userId } } },
              ],
            }
          : {}),
      },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      take: 500,
    });
    const counts = await this.prisma.db.hrApplication.groupBy({
      by: ['jobId', 'outcome', 'stage'],
      where: { jobId: { in: jobs.map((j) => j.id) }, ...this.applicationWhere(actor) },
      _count: { _all: true },
    });
    const depts = await this.prisma.db.department.findMany({
      where: { organizationId: actor.organizationId },
      select: { id: true, key: true, name: true },
    });
    const dept = new Map(depts.map((d) => [d.id, { key: d.key, name: d.name }]));
    const names = await this.names(
      actor,
      jobs.map((j) => j.ownerId),
    );
    return jobs.map((j) => {
      const mine = counts.filter((c) => c.jobId === j.id);
      const byStage: Record<string, number> = {};
      for (const c of mine)
        if (c.outcome === 'active') byStage[c.stage] = (byStage[c.stage] ?? 0) + c._count._all;
      return {
        id: j.id,
        title: j.title,
        department: j.departmentId ? (dept.get(j.departmentId) ?? null) : null,
        location: j.location,
        employmentType: j.employmentType,
        status: j.status,
        openings: j.openings,
        description: j.description,
        stages: j.stages,
        owner: this.person(names, j.ownerId),
        counts: {
          active: mine.filter((c) => c.outcome === 'active').reduce((n, c) => n + c._count._all, 0),
          hired: mine.filter((c) => c.outcome === 'hired').reduce((n, c) => n + c._count._all, 0),
          byStage,
        },
        careersVisible: j.careersVisible,
        createdAt: j.createdAt.toISOString(),
      };
    });
  }

  async createJob(
    actor: StaffActor,
    input: z.output<typeof jobInputSchema>,
  ): Promise<{ id: string }> {
    this.requireManageJobs(actor);
    const departmentId = await this.departmentId(actor, input.departmentKey);
    if (input.ownerId) await this.assertStaff(actor, [input.ownerId], 'ownerId');
    return this.prisma.db.$transaction(async (tx) => {
      const job = await tx.hrJob.create({
        data: {
          organizationId: actor.organizationId,
          branchId: actor.branchId,
          departmentId,
          title: input.title,
          location: input.location ?? null,
          employmentType: input.employmentType,
          status: input.status,
          openings: input.openings,
          description: input.description ?? null,
          careersVisible: input.careersVisible,
          stages: input.stages ?? [...DEFAULT_STAGES],
          ownerId: input.ownerId ?? actor.userId,
          createdBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'hr.job_created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_job',
        entityId: job.id,
        metadata: { title: job.title },
      });
      return { id: job.id };
    });
  }

  async updateJob(
    actor: StaffActor,
    id: string,
    input: z.output<typeof jobInputSchema>,
  ): Promise<void> {
    this.requireManageJobs(actor);
    const job = await this.prisma.db.hrJob.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!job) throw Problem.notFound();
    const stages = input.stages ?? job.stages;
    const used = await this.prisma.db.hrApplication.findMany({
      where: { jobId: id, outcome: 'active', stage: { notIn: stages } },
      select: { stage: true },
      distinct: ['stage'],
    });
    if (used.length)
      throw Problem.validation([
        {
          path: 'stages',
          message: `Move candidates out of these stages first: ${used.map((u) => u.stage).join(', ')}.`,
        },
      ]);
    const departmentId = await this.departmentId(actor, input.departmentKey);
    if (input.ownerId) await this.assertStaff(actor, [input.ownerId], 'ownerId');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.hrJob.update({
        where: { id },
        data: {
          title: input.title,
          departmentId,
          location: input.location ?? null,
          employmentType: input.employmentType,
          status: input.status,
          openings: input.openings,
          description: input.description ?? null,
          careersVisible: input.careersVisible,
          stages,
          ...(input.ownerId !== undefined ? { ownerId: input.ownerId } : {}),
          version: { increment: 1 },
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'hr.job_updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_job',
        entityId: id,
        diff: {
          status: { from: job.status, to: input.status },
          title: { from: job.title, to: input.title },
        },
      });
    });
  }

  // ───────────── Candidates and applications ─────────────

  async listApplications(
    actor: StaffActor,
    q: { jobId?: string | undefined; outcome?: string | undefined; search?: string | undefined },
  ): Promise<ApplicationCard[]> {
    const outcome = q.outcome ?? 'active';
    const rows = await this.prisma.db.hrApplication.findMany({
      where: {
        AND: [
          this.applicationWhere(actor),
          q.jobId ? { jobId: q.jobId } : {},
          outcome === 'all' ? {} : { outcome: outcome as 'active' },
          q.search
            ? {
                candidate: {
                  OR: [
                    { fullName: { contains: q.search, mode: 'insensitive' } },
                    { phoneE164: { contains: q.search } },
                    { email: { contains: q.search, mode: 'insensitive' } },
                  ],
                },
              }
            : {},
        ],
      },
      include: {
        candidate: { select: { id: true, fullName: true, phoneE164: true, source: true } },
        job: { select: { id: true, title: true } },
        interviews: {
          where: { status: 'scheduled', startsAt: { gte: new Date() } },
          orderBy: { startsAt: 'asc' },
          take: 1,
          select: { startsAt: true },
        },
      },
      orderBy: { stageChangedAt: 'desc' },
      take: 1000,
    });
    const names = await this.names(
      actor,
      rows.map((r) => r.ownerId),
    );
    return rows.map((r) => ({
      id: r.id,
      candidate: {
        id: r.candidate.id,
        fullName: r.candidate.fullName,
        phone: r.candidate.phoneE164,
        source: r.candidate.source,
      },
      job: r.job,
      stage: r.stage,
      outcome: r.outcome,
      appliedAt: r.appliedAt.toISOString(),
      stageChangedAt: r.stageChangedAt.toISOString(),
      nextInterviewAt: r.interviews[0]?.startsAt.toISOString() ?? null,
      owner: this.person(names, r.ownerId),
    }));
  }

  async createCandidate(
    actor: StaffActor,
    input: z.output<typeof candidateInputSchema>,
  ): Promise<{ id: string; applicationId: string | null }> {
    if (!scopeFilter(actor, 'candidate.update')) throw Problem.forbidden();
    const job = input.jobId
      ? await this.prisma.db.hrJob.findFirst({
          where: { id: input.jobId, organizationId: actor.organizationId },
        })
      : null;
    if (input.jobId && !job) throw Problem.validation([{ path: 'jobId', message: 'Unknown job.' }]);
    if (job && job.status !== 'open')
      throw Problem.validation([{ path: 'jobId', message: 'This job is not open.' }]);
    return this.prisma.db.$transaction(async (tx) => {
      const c = await tx.hrCandidate.create({
        data: {
          organizationId: actor.organizationId,
          fullName: input.fullName,
          email: input.email?.toLowerCase() ?? null,
          phoneE164: input.phone ?? null,
          nationality: input.nationality ?? null,
          currentLocation: input.currentLocation ?? null,
          uaeVisaStatus: input.uaeVisaStatus ?? null,
          noticePeriod: input.noticePeriod ?? null,
          expectedSalaryEnc:
            input.expectedSalary != null
              ? this.crypto.encrypt(String(input.expectedSalary), SALARY_CONTEXT)
              : null,
          source: input.source,
          tags: input.tags,
          summary: input.summary ?? null,
          ownerId: actor.userId,
          createdBy: actor.userId,
        },
      });
      let applicationId: string | null = null;
      if (job) {
        const app = await tx.hrApplication.create({
          data: {
            organizationId: actor.organizationId,
            candidateId: c.id,
            jobId: job.id,
            stage: job.stages[0] ?? 'applied',
            ownerId: actor.userId,
            events: { create: { toStage: job.stages[0] ?? 'applied', actorId: actor.userId } },
          },
        });
        applicationId = app.id;
      }
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'hr.candidate_created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_candidate',
        entityId: c.id,
        metadata: { jobId: job?.id ?? null, source: input.source },
      });
      return { id: c.id, applicationId };
    });
  }

  async updateCandidate(
    actor: StaffActor,
    id: string,
    input: z.output<typeof candidateInputSchema>,
  ): Promise<void> {
    const c = await this.prisma.db.hrCandidate.findFirst({
      where: { id, ...this.candidateWhere(actor) },
    });
    if (!c) throw Problem.notFound();
    // Read scope already limits a recruiter to their own candidates.
    if (!scopeFilter(actor, 'candidate.update')) throw Problem.forbidden();
    const canPay = authorize(actor, 'compensation.read').allowed;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.hrCandidate.update({
        where: { id },
        data: {
          fullName: input.fullName,
          email: input.email?.toLowerCase() ?? null,
          phoneE164: input.phone ?? null,
          nationality: input.nationality ?? null,
          currentLocation: input.currentLocation ?? null,
          uaeVisaStatus: input.uaeVisaStatus ?? null,
          noticePeriod: input.noticePeriod ?? null,
          // Someone who cannot see pay cannot change it either.
          ...(canPay && input.expectedSalary !== undefined
            ? {
                expectedSalaryEnc:
                  input.expectedSalary === null
                    ? null
                    : this.crypto.encrypt(String(input.expectedSalary), SALARY_CONTEXT),
              }
            : {}),
          source: input.source,
          tags: input.tags,
          summary: input.summary ?? null,
          version: { increment: 1 },
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'hr.candidate_updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_candidate',
        entityId: id,
      });
    });
  }

  async apply(actor: StaffActor, candidateId: string, jobId: string): Promise<{ id: string }> {
    const c = await this.prisma.db.hrCandidate.findFirst({
      where: { id: candidateId, ...this.candidateWhere(actor) },
    });
    if (!c) throw Problem.notFound();
    if (!scopeFilter(actor, 'candidate.update')) throw Problem.forbidden();
    const job = await this.prisma.db.hrJob.findFirst({
      where: { id: jobId, organizationId: actor.organizationId },
    });
    if (!job) throw Problem.validation([{ path: 'jobId', message: 'Unknown job.' }]);
    if (job.status !== 'open')
      throw Problem.validation([{ path: 'jobId', message: 'This job is not open.' }]);
    const exists = await this.prisma.db.hrApplication.findUnique({
      where: { candidateId_jobId: { candidateId, jobId } },
    });
    if (exists) throw Problem.conflict('This candidate already applied for this job.');
    return this.prisma.db.$transaction(async (tx) => {
      const stage = job.stages[0] ?? 'applied';
      const app = await tx.hrApplication.create({
        data: {
          organizationId: actor.organizationId,
          candidateId,
          jobId,
          stage,
          ownerId: actor.userId,
          events: { create: { toStage: stage, actorId: actor.userId } },
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'hr.application_created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_application',
        entityId: app.id,
        metadata: { candidateId, jobId },
      });
      return { id: app.id };
    });
  }

  async moveStage(
    actor: StaffActor,
    applicationId: string,
    stage: string,
    note: string | undefined,
  ): Promise<void> {
    const app = await this.loadApplication(actor, applicationId, true);
    if (!app.job.stages.includes(stage))
      throw Problem.validation([{ path: 'stage', message: 'This job has no such stage.' }]);
    if (app.outcome !== 'active')
      throw Problem.conflict('Reopen this application before moving it.');
    if (app.stage === stage) return;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.hrApplication.update({
        where: { id: app.id },
        data: { stage, stageChangedAt: new Date(), version: { increment: 1 } },
      });
      await tx.hrApplicationEvent.create({
        data: {
          applicationId: app.id,
          fromStage: app.stage,
          toStage: stage,
          note: note ?? null,
          actorId: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'hr.application_moved',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_application',
        entityId: app.id,
        diff: { stage: { from: app.stage, to: stage } },
      });
    });
  }

  async setOutcome(
    actor: StaffActor,
    applicationId: string,
    outcome: 'active' | 'hired' | 'rejected' | 'withdrawn' | 'talent_pool',
    reason: string | undefined,
  ): Promise<void> {
    const app = await this.loadApplication(actor, applicationId, true);
    if (app.outcome === outcome) return;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.hrApplication.update({
        where: { id: app.id },
        data: {
          outcome,
          outcomeReason: outcome === 'active' ? null : (reason ?? null),
          stageChangedAt: new Date(),
          version: { increment: 1 },
        },
      });
      // Pending interviews are cancelled when an application closes.
      if (outcome !== 'active')
        await tx.hrInterview.updateMany({
          where: { applicationId: app.id, status: 'scheduled' },
          data: { status: 'cancelled' },
        });
      await tx.hrApplicationEvent.create({
        data: { applicationId: app.id, outcome, note: reason ?? null, actorId: actor.userId },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'hr.application_outcome',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_application',
        entityId: app.id,
        diff: { outcome: { from: app.outcome, to: outcome } },
      });
    });
  }

  async candidate(actor: StaffActor, id: string): Promise<CandidateDetail> {
    const c = await this.prisma.db.hrCandidate.findFirst({
      where: { id, ...this.candidateWhere(actor) },
      include: {
        files: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' }, take: 50 },
        applications: {
          where: this.applicationWhere(actor),
          orderBy: { appliedAt: 'desc' },
          include: {
            job: { select: { id: true, title: true } },
            events: { orderBy: { at: 'asc' } },
            interviews: {
              orderBy: { startsAt: 'asc' },
              include: { panel: true, scorecards: { orderBy: { submittedAt: 'asc' } } },
            },
          },
        },
      },
    });
    if (!c) throw Problem.notFound();
    const canPay = authorize(actor, 'compensation.read').allowed;
    const people = [
      c.ownerId,
      ...c.files.map((f) => f.uploadedBy),
      ...c.applications.flatMap((a) => [
        a.ownerId,
        ...a.events.map((e) => e.actorId),
        ...a.interviews.flatMap((i) => [
          ...i.panel.map((p) => p.userId),
          ...i.scorecards.map((s) => s.interviewerId),
        ]),
      ]),
    ];
    const names = await this.names(actor, people);
    const duplicates = await this.prisma.db.hrCandidate.findMany({
      where: {
        AND: [
          this.candidateWhere(actor),
          { id: { not: c.id } },
          {
            OR: [
              ...(c.phoneE164 ? [{ phoneE164: c.phoneE164 }] : []),
              ...(c.email ? [{ email: c.email }] : []),
            ],
          },
        ],
      },
      select: { id: true, fullName: true, phoneE164: true, email: true },
      take: 5,
    });
    return {
      id: c.id,
      fullName: c.fullName,
      email: c.email,
      phone: c.phoneE164,
      nationality: c.nationality,
      currentLocation: c.currentLocation,
      uaeVisaStatus: c.uaeVisaStatus,
      noticePeriod: c.noticePeriod,
      expectedSalary:
        canPay && c.expectedSalaryEnc
          ? Number(this.crypto.decrypt(c.expectedSalaryEnc, SALARY_CONTEXT))
          : null,
      expectedSalaryHidden: !canPay,
      source: c.source,
      tags: c.tags,
      summary: c.summary,
      owner: this.person(names, c.ownerId),
      createdAt: c.createdAt.toISOString(),
      applications: c.applications.map((a) => ({
        id: a.id,
        candidate: { id: c.id, fullName: c.fullName, phone: c.phoneE164, source: c.source },
        job: a.job,
        stage: a.stage,
        outcome: a.outcome,
        appliedAt: a.appliedAt.toISOString(),
        stageChangedAt: a.stageChangedAt.toISOString(),
        nextInterviewAt:
          a.interviews
            .find((i) => i.status === 'scheduled' && i.startsAt > new Date())
            ?.startsAt.toISOString() ?? null,
        owner: this.person(names, a.ownerId),
        events: a.events.map((e) => ({
          at: e.at.toISOString(),
          fromStage: e.fromStage,
          toStage: e.toStage,
          outcome: e.outcome,
          note: e.note,
          actor: e.actorId ? (names.get(e.actorId) ?? '') : null,
        })),
        interviews: a.interviews.map((i) => ({
          ...this.interviewView(actor, i, { id: c.id, fullName: c.fullName }, a.job, names),
          scorecards: i.scorecards.map((s) => this.scorecardView(s, names)),
        })),
      })),
      duplicates: duplicates.map((d) => ({
        id: d.id,
        fullName: d.fullName,
        matchedOn: d.phoneE164 && d.phoneE164 === c.phoneE164 ? 'phone' : 'email',
      })),
      files: c.files.map((f) => ({
        id: f.id,
        kind: f.kind as CandidateFileKind,
        fileName: f.fileName,
        mimeType: f.mimeType,
        size: f.fileSize,
        uploadedBy: f.uploadedBy ? (names.get(f.uploadedBy) ?? '') : null,
        createdAt: f.createdAt.toISOString(),
      })),
    };
  }

  // ───────────── Interviews ─────────────

  private interviewView(
    actor: StaffActor,
    i: {
      id: string;
      applicationId: string;
      round: string;
      startsAt: Date;
      durationMin: number;
      mode: InterviewView['mode'];
      location: string | null;
      videoUrl: string | null;
      status: InterviewView['status'];
      notes: string | null;
      reminderSentAt: Date | null;
      panel: { userId: string }[];
      scorecards: { interviewerId: string }[];
    },
    candidate: { id: string; fullName: string },
    job: { id: string; title: string },
    names: Map<string, string>,
  ): InterviewView {
    const onPanel = i.panel.some((p) => p.userId === actor.userId);
    return {
      id: i.id,
      applicationId: i.applicationId,
      candidate,
      job,
      round: i.round,
      startsAt: i.startsAt.toISOString(),
      durationMin: i.durationMin,
      mode: i.mode,
      location: i.location,
      videoUrl: i.videoUrl,
      status: i.status,
      notes: i.notes,
      reminderSentAt: i.reminderSentAt?.toISOString() ?? null,
      panel: i.panel.map((p) => ({
        id: p.userId,
        name: names.get(p.userId) ?? '',
        submitted: i.scorecards.some((s) => s.interviewerId === p.userId),
      })),
      canScore:
        onPanel &&
        i.status !== 'cancelled' &&
        authorize(actor, 'scorecard.submit', {
          organizationId: actor.organizationId,
          branchId: actor.branchId,
          ownerId: actor.userId,
        }).allowed,
    };
  }

  private scorecardView(
    s: {
      id: string;
      interviewerId: string;
      recommendation: ScorecardView['recommendation'];
      ratings: Prisma.JsonValue;
      comments: string | null;
      submittedAt: Date;
    },
    names: Map<string, string>,
  ): ScorecardView {
    return {
      id: s.id,
      interviewer: { id: s.interviewerId, name: names.get(s.interviewerId) ?? '' },
      recommendation: s.recommendation,
      ratings: Array.isArray(s.ratings)
        ? (s.ratings as { criterion: string; score: number }[])
        : [],
      comments: s.comments,
      submittedAt: s.submittedAt.toISOString(),
    };
  }

  /**
   * Interviews between two instants. HR sees every interview in their read scope; everyone else
   * with `scorecard.submit` sees only interviews they sit on.
   */
  async listInterviews(
    actor: StaffActor,
    q: { from: Date; to: Date; mine: boolean },
  ): Promise<InterviewView[]> {
    const canRead = Boolean(scopeFilter(actor, 'candidate.read'));
    const canScore = Boolean(scopeFilter(actor, 'scorecard.submit'));
    if (!canRead && !canScore) throw Problem.forbidden();
    const onlyMine = q.mine || !canRead;
    const rows = await this.prisma.db.hrInterview.findMany({
      where: {
        organizationId: actor.organizationId,
        startsAt: { gte: q.from, lt: q.to },
        ...(onlyMine
          ? { panel: { some: { userId: actor.userId } } }
          : { application: this.applicationWhere(actor) }),
      },
      include: {
        panel: true,
        scorecards: { select: { interviewerId: true } },
        application: {
          select: {
            job: { select: { id: true, title: true } },
            candidate: { select: { id: true, fullName: true } },
          },
        },
      },
      orderBy: { startsAt: 'asc' },
      take: 500,
    });
    const names = await this.names(
      actor,
      rows.flatMap((r) => r.panel.map((p) => p.userId)),
    );
    return rows.map((r) =>
      this.interviewView(actor, r, r.application.candidate, r.application.job, names),
    );
  }

  async scheduleInterview(
    actor: StaffActor,
    input: z.output<typeof interviewInputSchema>,
  ): Promise<{ id: string }> {
    const app = await this.loadApplication(actor, input.applicationId, true);
    if (app.outcome !== 'active')
      throw Problem.conflict('This application is closed. Reopen it to schedule an interview.');
    const panel = [...new Set(input.panel)];
    await this.assertStaff(actor, panel, 'panel');
    const startsAt = new Date(input.startsAt);
    if (input.mode === 'video' && !input.videoUrl)
      throw Problem.validation([{ path: 'videoUrl', message: 'Add the video call link.' }]);
    return this.prisma.db.$transaction(async (tx) => {
      const interview = await tx.hrInterview.create({
        data: {
          organizationId: actor.organizationId,
          applicationId: app.id,
          round: input.round,
          startsAt,
          durationMin: input.durationMin,
          mode: input.mode,
          location: input.location ?? null,
          videoUrl: input.videoUrl ?? null,
          notes: input.notes ?? null,
          createdBy: actor.userId,
          panel: { createMany: { data: panel.map((userId) => ({ userId })) } },
        },
      });
      await tx.hrApplicationEvent.create({
        data: {
          applicationId: app.id,
          note: `Interview scheduled: ${input.round}`,
          actorId: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'hr.interview_scheduled',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_interview',
        entityId: interview.id,
        metadata: { applicationId: app.id, startsAt: startsAt.toISOString(), panel },
      });
      return { id: interview.id };
    });
  }

  async updateInterview(
    actor: StaffActor,
    id: string,
    input: {
      status?: InterviewView['status'];
      notes?: string | undefined;
      startsAt?: string;
      durationMin?: number;
    },
  ): Promise<void> {
    const interview = await this.prisma.db.hrInterview.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!interview) throw Problem.notFound();
    await this.loadApplication(actor, interview.applicationId, true);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.hrInterview.update({
        where: { id },
        data: {
          ...(input.status ? { status: input.status } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(input.startsAt ? { startsAt: new Date(input.startsAt), status: 'scheduled' } : {}),
          ...(input.durationMin ? { durationMin: input.durationMin } : {}),
          version: { increment: 1 },
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: input.startsAt ? 'hr.interview_rescheduled' : 'hr.interview_updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_interview',
        entityId: id,
        diff: {
          ...(input.status ? { status: { from: interview.status, to: input.status } } : {}),
          ...(input.startsAt
            ? { startsAt: { from: interview.startsAt.toISOString(), to: input.startsAt } }
            : {}),
        },
      });
    });
  }

  async submitScorecard(
    actor: StaffActor,
    interviewId: string,
    input: z.output<typeof scorecardInputSchema>,
  ): Promise<void> {
    if (!scopeFilter(actor, 'scorecard.submit')) throw Problem.forbidden();
    const interview = await this.prisma.db.hrInterview.findFirst({
      where: {
        id: interviewId,
        organizationId: actor.organizationId,
        panel: { some: { userId: actor.userId } },
      },
    });
    if (!interview) throw Problem.notFound();
    if (interview.status === 'cancelled') throw Problem.conflict('This interview was cancelled.');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.hrScorecard.upsert({
        where: { interviewId_interviewerId: { interviewId, interviewerId: actor.userId } },
        create: {
          interviewId,
          interviewerId: actor.userId,
          recommendation: input.recommendation,
          ratings: input.ratings,
          comments: input.comments ?? null,
        },
        update: {
          recommendation: input.recommendation,
          ratings: input.ratings,
          comments: input.comments ?? null,
          submittedAt: new Date(),
        },
      });
      if (interview.status === 'scheduled')
        await tx.hrInterview.update({ where: { id: interviewId }, data: { status: 'completed' } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'hr.scorecard_submitted',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_interview',
        entityId: interviewId,
        metadata: { recommendation: input.recommendation },
      });
    });
  }

  /** A panel member's own scorecard, to prefill the form when they edit it. */
  async myScorecard(actor: StaffActor, interviewId: string): Promise<ScorecardView | null> {
    const s = await this.prisma.db.hrScorecard.findUnique({
      where: { interviewId_interviewerId: { interviewId, interviewerId: actor.userId } },
    });
    if (!s) return null;
    return this.scorecardView(s, new Map([[actor.userId, actor.displayName]]));
  }
}
