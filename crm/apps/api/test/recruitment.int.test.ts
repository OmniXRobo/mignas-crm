import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import type {
  CandidateDetail,
  CandidateFileView,
  InterviewView,
  JobSummary,
  RecruitmentOptions,
} from '@flydesk/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, browser, PORTAL_ORIGIN, signInAndEnroll } from './harness.js';

/**
 * Recruitment over real HTTP: an HR Manager sets up a job, a recruiter adds candidates, a Sales
 * Manager sits on the interview panel, and people outside HR see nothing.
 */
const PASSWORD = 'a long enough password 1';

let app: INestApplication;
let db: PrismaClient;
const agents = new Map<string, Agent>();
const ids = new Map<string, string>();

async function staff(email: string, roleKey: string, departmentKey: string): Promise<Agent> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const dept = await db.department.findFirstOrThrow({ where: { key: departmentKey } });
  const user = await db.user.upsert({
    where: { organizationId_email: { organizationId: org.id, email } },
    update: {},
    create: {
      organizationId: org.id,
      branchId: branch.id,
      departmentId: dept.id,
      email,
      displayName: email.split('@')[0] ?? email,
      status: 'active',
      passwordHash: await hashPassword(PASSWORD),
      roles: { create: { roleId: role.id } },
    },
  });
  ids.set(roleKey, user.id);
  return (await signInAndEnroll(app, email, PASSWORD)).agent;
}

const hr = () => agents.get('hr_manager') as Agent;
const recruiter = () => agents.get('recruiter') as Agent;
const panelist = () => agents.get('sales_manager') as Agent;
const outsider = () => agents.get('sales_executive') as Agent;

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  agents.set('hr_manager', await staff('hr.lead@demo.test', 'hr_manager', 'hr'));
  agents.set('recruiter', await staff('rita.recruits@demo.test', 'recruiter', 'hr'));
  agents.set('sales_manager', await staff('sam.sales@demo.test', 'sales_manager', 'sales'));
  agents.set('sales_executive', await staff('eve.exec@demo.test', 'sales_executive', 'sales'));
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
});

let jobId = '';
let candidateId = '';
let applicationId = '';
let interviewId = '';

describe('jobs', () => {
  it('an HR Manager opens a job with the default pipeline', async () => {
    const res = await hr()
      .post('/api/v1/recruitment/jobs')
      .send({ title: 'Visa Consultant', departmentKey: 'visa_ops', location: 'Dubai', openings: 3 })
      .expect(201);
    jobId = (res.body as { id: string }).id;
    const jobs = (await hr().get('/api/v1/recruitment/jobs').expect(200)).body as JobSummary[];
    const job = jobs.find((j) => j.id === jobId);
    expect(job?.stages).toEqual([
      'applied',
      'screening',
      'assessment',
      'interview_1',
      'interview_2',
      'offer',
    ]);
    expect(job?.department).toBeTruthy();
  });

  it('a recruiter can see open jobs but cannot create or edit them', async () => {
    const jobs = (await recruiter().get('/api/v1/recruitment/jobs').expect(200))
      .body as JobSummary[];
    expect(jobs.some((j) => j.id === jobId)).toBe(true);
    await recruiter().post('/api/v1/recruitment/jobs').send({ title: 'Nope job' }).expect(403);
  });

  it('nobody outside HR sees recruitment at all', async () => {
    await outsider().get('/api/v1/recruitment/jobs').expect(403);
    await panelist().get('/api/v1/recruitment/jobs').expect(403);
    await outsider().get('/api/v1/recruitment/staff').expect(403);
    await outsider().get('/api/v1/recruitment/options').expect(403);
  });

  it('tells each screen what the viewer may do', async () => {
    const asRecruiter = (await recruiter().get('/api/v1/recruitment/options').expect(200))
      .body as RecruitmentOptions;
    expect(asRecruiter.departments.map((d) => d.key)).toContain('visa_ops');
    expect(asRecruiter).toMatchObject({ canManageJobs: false, canSeePay: false });
    expect(asRecruiter.staff.length).toBeGreaterThan(0);
    const asHr = (await hr().get('/api/v1/recruitment/options').expect(200))
      .body as RecruitmentOptions;
    expect(asHr).toMatchObject({ canManageJobs: true, canSeePay: true });
  });
});

describe('candidates and the pipeline', () => {
  it('a recruiter adds a walk-in candidate straight onto the job', async () => {
    const res = await recruiter()
      .post('/api/v1/recruitment/candidates')
      .send({
        fullName: 'Aisha Rahman',
        phone: '+971501112233',
        email: 'Aisha@example.com',
        nationality: 'India',
        uaeVisaStatus: 'Visit visa',
        expectedSalary: 6500,
        source: 'walk_in',
        tags: ['arabic', 'experienced'],
        jobId,
      })
      .expect(201);
    const body = res.body as { id: string; applicationId: string };
    candidateId = body.id;
    applicationId = body.applicationId;
    expect(applicationId).toBeTruthy();
  });

  it('rejects a phone number that is not in international format', async () => {
    await recruiter()
      .post('/api/v1/recruitment/candidates')
      .send({ fullName: 'Bad Phone', phone: '0501112233' })
      .expect(400);
  });

  it('flags a likely duplicate by phone', async () => {
    const res = await recruiter()
      .post('/api/v1/recruitment/candidates')
      .send({ fullName: 'Aisha R.', phone: '+971501112233' })
      .expect(201);
    const dup = (res.body as { id: string }).id;
    const detail = (await recruiter().get(`/api/v1/recruitment/candidates/${dup}`).expect(200))
      .body as CandidateDetail;
    expect(detail.duplicates).toEqual([
      expect.objectContaining({ id: candidateId, matchedOn: 'phone' }),
    ]);
  });

  it('only people who may see pay see the expected salary', async () => {
    const asRecruiter = (
      await recruiter().get(`/api/v1/recruitment/candidates/${candidateId}`).expect(200)
    ).body as CandidateDetail;
    expect(asRecruiter.expectedSalary).toBeNull();
    expect(asRecruiter.expectedSalaryHidden).toBe(true);
    const asHr = (await hr().get(`/api/v1/recruitment/candidates/${candidateId}`).expect(200))
      .body as CandidateDetail;
    expect(asHr.expectedSalary).toBe(6500);
    const raw = await db.hrCandidate.findUniqueOrThrow({ where: { id: candidateId } });
    expect(Buffer.from(raw.expectedSalaryEnc ?? []).toString('utf8')).not.toContain('6500');
  });

  it('moves through stages with history, and refuses unknown stages', async () => {
    await recruiter()
      .post(`/api/v1/recruitment/applications/${applicationId}/stage`)
      .send({ stage: 'screening', note: 'Good phone screen' })
      .expect(204);
    await recruiter()
      .post(`/api/v1/recruitment/applications/${applicationId}/stage`)
      .send({ stage: 'interview_1' })
      .expect(204);
    await recruiter()
      .post(`/api/v1/recruitment/applications/${applicationId}/stage`)
      .send({ stage: 'not_a_stage' })
      .expect(400);
    const detail = (
      await recruiter().get(`/api/v1/recruitment/candidates/${candidateId}`).expect(200)
    ).body as CandidateDetail;
    const events = detail.applications[0]?.events ?? [];
    expect(events.map((e) => e.toStage).filter(Boolean)).toEqual([
      'applied',
      'screening',
      'interview_1',
    ]);
    expect(events[1]?.note).toBe('Good phone screen');
  });

  it('the job board shows the candidate in the right column', async () => {
    const jobs = (await hr().get('/api/v1/recruitment/jobs').expect(200)).body as JobSummary[];
    expect(jobs.find((j) => j.id === jobId)?.counts.byStage).toMatchObject({ interview_1: 1 });
  });
});

describe('interviews and scorecards', () => {
  it('schedules an interview with a Sales Manager on the panel', async () => {
    const startsAt = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
    await recruiter()
      .post('/api/v1/recruitment/interviews')
      .send({
        applicationId,
        round: 'Interview 1',
        startsAt,
        mode: 'video',
        panel: [ids.get('sales_manager')],
      })
      .expect(400); // a video interview needs its link
    const res = await recruiter()
      .post('/api/v1/recruitment/interviews')
      .send({
        applicationId,
        round: 'Interview 1',
        startsAt,
        durationMin: 45,
        mode: 'video',
        videoUrl: 'https://meet.example.com/abc',
        panel: [ids.get('sales_manager'), ids.get('recruiter')],
      })
      .expect(201);
    interviewId = (res.body as { id: string }).id;
  });

  it('the panel member sees only their interview; outsiders see none', async () => {
    const from = new Date(Date.now() - 3600_000).toISOString();
    const to = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    const mine = (
      await panelist().get('/api/v1/recruitment/interviews').query({ from, to }).expect(200)
    ).body as InterviewView[];
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      id: interviewId,
      candidate: { fullName: 'Aisha Rahman' },
      canScore: true,
    });
    // …but the panel member still cannot open the candidate file.
    await panelist().get(`/api/v1/recruitment/candidates/${candidateId}`).expect(403);
    await outsider().get('/api/v1/recruitment/interviews').query({ from, to }).expect(403);
  });

  it('panel members submit scorecards; others cannot', async () => {
    const card = {
      recommendation: 'yes',
      ratings: [
        { criterion: 'communication', score: 4 },
        { criterion: 'experience', score: 3 },
      ],
      comments: 'Clear and confident.',
    };
    await panelist()
      .put(`/api/v1/recruitment/interviews/${interviewId}/scorecard`)
      .send(card)
      .expect(204);
    await hr()
      .put(`/api/v1/recruitment/interviews/${interviewId}/scorecard`)
      .send(card)
      .expect(404); // not on the panel
    await panelist()
      .put(`/api/v1/recruitment/interviews/${interviewId}/scorecard`)
      .send({ ...card, ratings: [{ criterion: 'communication', score: 9 }] })
      .expect(400);
    const detail = (await hr().get(`/api/v1/recruitment/candidates/${candidateId}`).expect(200))
      .body as CandidateDetail;
    const interview = detail.applications[0]?.interviews[0];
    expect(interview?.status).toBe('completed');
    expect(interview?.scorecards).toEqual([
      expect.objectContaining({ recommendation: 'yes', comments: 'Clear and confident.' }),
    ]);
    expect(interview?.panel.find((p) => p.id === ids.get('sales_manager'))?.submitted).toBe(true);
  });

  it('a no-show is recorded, and a rejection cancels pending interviews', async () => {
    const startsAt = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
    const second = (
      await recruiter()
        .post('/api/v1/recruitment/interviews')
        .send({ applicationId, round: 'Interview 2', startsAt, panel: [ids.get('hr_manager')] })
        .expect(201)
    ).body as { id: string };
    await recruiter()
      .patch(`/api/v1/recruitment/interviews/${interviewId}`)
      .send({ status: 'no_show' })
      .expect(204);
    await hr()
      .post(`/api/v1/recruitment/applications/${applicationId}/outcome`)
      .send({ outcome: 'rejected', reason: 'Salary expectations' })
      .expect(204);
    const row = await db.hrInterview.findUniqueOrThrow({ where: { id: second.id } });
    expect(row.status).toBe('cancelled');
    await recruiter()
      .post(`/api/v1/recruitment/applications/${applicationId}/stage`)
      .send({ stage: 'offer' })
      .expect(409);
  });

  it('every step is in the audit log', async () => {
    const actions = (
      await db.auditLog.findMany({
        where: { action: { startsWith: 'hr.' } },
        select: { action: true },
      })
    ).map((a) => a.action);
    for (const a of [
      'hr.job_created',
      'hr.candidate_created',
      'hr.application_moved',
      'hr.interview_scheduled',
      'hr.scorecard_submitted',
      'hr.interview_updated',
      'hr.application_outcome',
    ])
      expect(actions).toContain(a);
  });
});

describe('clients', () => {
  it('a client portal session never reaches recruitment', async () => {
    await browser(app, PORTAL_ORIGIN).get('/api/v1/recruitment/jobs').expect(401);
  });
});

describe('CVs and documents', () => {
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  let fileId = '';

  it('a recruiter uploads a CV; the file is kept privately with who added it', async () => {
    const res = await recruiter()
      .post(`/api/v1/recruitment/candidates/${candidateId}/files`)
      .field('kind', 'cv')
      .attach('file', PDF, { filename: 'Aisha Rahman CV.pdf', contentType: 'application/pdf' })
      .expect(201);
    fileId = (res.body as { id: string }).id;
    const detail = (
      await recruiter().get(`/api/v1/recruitment/candidates/${candidateId}`).expect(200)
    ).body as CandidateDetail;
    expect(detail.files).toEqual([
      expect.objectContaining({
        id: fileId,
        kind: 'cv',
        fileName: 'Aisha Rahman CV.pdf',
        mimeType: 'application/pdf',
        size: PDF.byteLength,
        uploadedBy: 'rita.recruits',
      }),
    ]);
    const row = await db.hrCandidateFile.findUniqueOrThrow({ where: { id: fileId } });
    expect(row.storageKey).toContain(`/hr/candidates/${candidateId}/`);
  });

  it('downloads exactly what was uploaded, always as a download', async () => {
    const res = await hr()
      .get(`/api/v1/recruitment/files/${fileId}`)
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => {
          done(null, Buffer.concat(chunks));
        });
      })
      .expect(200);
    expect(Buffer.compare(res.body as Buffer, PDF)).toBe(0);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toContain('attachment');
  });

  it('refuses files that are not a PDF, Word document or photo, or pretend to be one', async () => {
    await recruiter()
      .post(`/api/v1/recruitment/candidates/${candidateId}/files`)
      .attach('file', Buffer.from('MZ\x90\x00'), {
        filename: 'cv.exe',
        contentType: 'application/octet-stream',
      })
      .expect(400);
    // A program renamed to .pdf is caught by its first bytes.
    await recruiter()
      .post(`/api/v1/recruitment/candidates/${candidateId}/files`)
      .attach('file', Buffer.from('MZ\x90\x00 not a pdf'), {
        filename: 'cv.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    await recruiter()
      .post(`/api/v1/recruitment/candidates/${candidateId}/files`)
      .attach('file', Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]), {
        filename: 'huge.pdf',
        contentType: 'application/pdf',
      })
      .expect((r) => {
        expect([400, 413]).toContain(r.status);
      });
  });

  it('people outside HR and panel members cannot list, open or add files', async () => {
    for (const who of [panelist(), outsider()]) {
      await who.get(`/api/v1/recruitment/candidates/${candidateId}/files`).expect(403);
      await who.get(`/api/v1/recruitment/files/${fileId}`).expect(403);
      await who
        .post(`/api/v1/recruitment/candidates/${candidateId}/files`)
        .attach('file', PDF, { filename: 'x.pdf', contentType: 'application/pdf' })
        .expect(403);
      await who.delete(`/api/v1/recruitment/files/${fileId}`).expect(403);
    }
    await browser(app, PORTAL_ORIGIN).get(`/api/v1/recruitment/files/${fileId}`).expect(401);
  });

  it('removing a file hides it; uploads, downloads and removals are audited', async () => {
    await recruiter().delete(`/api/v1/recruitment/files/${fileId}`).expect(204);
    const files = (
      await recruiter().get(`/api/v1/recruitment/candidates/${candidateId}/files`).expect(200)
    ).body as CandidateFileView[];
    expect(files).toEqual([]);
    await hr().get(`/api/v1/recruitment/files/${fileId}`).expect(404);
    const actions = (
      await db.auditLog.findMany({ where: { entityId: candidateId }, select: { action: true } })
    ).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'hr.candidate_file_added',
        'hr.candidate_file_downloaded',
        'hr.candidate_file_removed',
      ]),
    );
  });
});

describe('careers page (ADR 0024)', () => {
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  let publicJob = '';
  let hiddenJob = '';
  const visitor = () => browser(app, PORTAL_ORIGIN);
  const form = (data: Record<string, unknown>) => JSON.stringify(data);

  beforeAll(async () => {
    publicJob = (
      (
        await hr()
          .post('/api/v1/recruitment/jobs')
          .send({
            title: 'Visa Consultant',
            departmentKey: 'visa_ops',
            location: 'Dubai',
            description: 'Help clients with UAE visas.',
            careersVisible: true,
          })
          .expect(201)
      ).body as { id: string }
    ).id;
    hiddenJob = (
      (await hr().post('/api/v1/recruitment/jobs').send({ title: 'Internal only' }).expect(201))
        .body as { id: string }
    ).id;
  });

  it('lists only open jobs marked for the careers page, without internal details', async () => {
    const jobs = (await visitor().get('/api/v1/careers/jobs').expect(200)).body as Record<
      string,
      unknown
    >[];
    expect(jobs.map((j) => j.id)).toContain(publicJob);
    expect(jobs.map((j) => j.id)).not.toContain(hiddenJob);
    const job = jobs.find((j) => j.id === publicJob);
    expect(Object.keys(job ?? {}).sort()).toEqual(
      ['department', 'description', 'employmentType', 'id', 'location', 'postedAt', 'title'].sort(),
    );
    await visitor().get(`/api/v1/careers/jobs/${hiddenJob}`).expect(404);
    const mine = (await hr().get('/api/v1/recruitment/jobs').expect(200)).body as JobSummary[];
    expect(mine.find((j) => j.id === publicJob)?.careersVisible).toBe(true);
  });

  it('an application with a CV becomes a candidate on the first stage, owned by the job owner', async () => {
    await visitor()
      .post(`/api/v1/careers/jobs/${publicJob}/apply`)
      .field(
        'data',
        form({
          fullName: 'Careers Applicant',
          phone: '+971507776655',
          email: 'Applicant@Example.com',
          message: 'I speak Arabic and English.',
          consent: true,
          website: '',
        }),
      )
      .attach('file', PDF, { filename: 'cv.pdf', contentType: 'application/pdf' })
      .expect(202);
    const c = await db.hrCandidate.findFirstOrThrow({
      where: { fullName: 'Careers Applicant' },
      include: { applications: { include: { events: true } }, files: true },
    });
    const job = await db.hrJob.findUniqueOrThrow({ where: { id: publicJob } });
    expect(c).toMatchObject({
      source: 'website',
      email: 'applicant@example.com',
      createdBy: null,
      ownerId: job.ownerId,
    });
    expect(c.applications).toHaveLength(1);
    expect(c.applications[0]?.stage).toBe(job.stages[0]);
    expect(c.applications[0]?.events[0]?.actorId).toBeNull();
    expect(c.files).toHaveLength(1);
    expect(c.files[0]).toMatchObject({ kind: 'cv', uploadedBy: null });
    const detail = (await hr().get(`/api/v1/recruitment/candidates/${c.id}`).expect(200))
      .body as CandidateDetail;
    expect(detail.applications[0]?.events[0]?.actor).toBeNull();
    expect(detail.files[0]?.uploadedBy).toBeNull();
  });

  it('needs consent, refuses closed jobs and quietly drops bot submissions', async () => {
    const base = { fullName: 'Someone Else', phone: '+971501231231' };
    await visitor()
      .post(`/api/v1/careers/jobs/${publicJob}/apply`)
      .field('data', form({ ...base, consent: false }))
      .expect(400);
    await visitor()
      .post(`/api/v1/careers/jobs/${hiddenJob}/apply`)
      .field('data', form({ ...base, consent: true }))
      .expect(404);
    await visitor()
      .post(`/api/v1/careers/jobs/${publicJob}/apply`)
      .field('data', form({ ...base, consent: true, website: 'http://spam.example' }))
      .expect(202);
    expect(await db.hrCandidate.count({ where: { fullName: 'Someone Else' } })).toBe(0);
  });
});
