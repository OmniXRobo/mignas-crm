import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import {
  type ImportPreview,
  type ImportSummary,
  matchColumns,
  type RegisterActivityView,
  type ClientCard,
  type RegisterLeadView,
  type RegisterOptions,
  type UploadedImport,
} from '@flydesk/shared';
import type { Response } from 'supertest';
import { LeadChatsService } from '../src/lead-register/lead-chats.service.js';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { readSheet, writeXlsx } from '../src/lead-register/sheets.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Lead register import (ADR 0067) over real HTTP: separate files for two consultants, the
 * consultant chosen always gets the file's leads, duplicates and repeated uploads, invalid rows
 * and statuses, the failed-rows file, permissions, edits with history, and the export.
 */
const PASSWORD = 'a long enough password 1';
const HEAD = [
  'Date',
  'Name',
  'Mobile Number',
  'Email',
  'Current Business',
  'Relevant Experience',
  'Budget (AED)',
  'Investment Interest',
  'Status',
];
const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

let app: INestApplication;
let db: PrismaClient;
let admin: Agent;
let gulf: Agent;
let nawaz: Agent;
let leader: Agent;
let gulfId = '';
let nawazId = '';
let otherDeptId = '';

async function staff(email: string, roleKey: string, departmentKey?: string, name?: string) {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const dept = departmentKey
    ? await db.department.findFirstOrThrow({ where: { key: departmentKey } })
    : null;
  const user = await db.user.upsert({
    where: { organizationId_email: { organizationId: org.id, email } },
    update: {},
    create: {
      organizationId: org.id,
      branchId: branch.id,
      departmentId: dept?.id ?? null,
      email,
      displayName: name ?? email.split('@')[0] ?? email,
      status: 'active',
      passwordHash: await hashPassword(PASSWORD),
      roles: { create: { roleId: role.id } },
    },
  });
  return { agent: (await signInAndEnroll(app, email, PASSWORD)).agent, id: user.id };
}

function xlsx(rows: (string | number | null)[][]): Buffer {
  return Buffer.from(
    writeXlsx([
      {
        name: 'Leads',
        columns: HEAD.map((h) => ({
          heading: h,
          width: 10,
          ...(h === 'Date' ? { date: true } : {}),
        })),
        rows,
      },
    ]),
  );
}

async function upload(agent: Agent, file: Buffer, name: string): Promise<UploadedImport> {
  const r = await agent
    .post('/api/v1/lead-register/imports')
    .attach('file', file, name)
    .expect(200);
  return r.body as UploadedImport;
}

function settings(u: UploadedImport, consultantId: string, extra: Record<string, unknown> = {}) {
  return { consultantId, mapping: u.mapping, countryCode: '971', ...extra };
}

async function importFile(
  agent: Agent,
  file: Buffer,
  name: string,
  consultantId: string,
  extra: Record<string, unknown> = {},
): Promise<{ upload: UploadedImport; preview: ImportPreview; summary: ImportSummary }> {
  const u = await upload(agent, file, name);
  const p = await agent
    .post(`/api/v1/lead-register/imports/${u.id}/preview`)
    .send(settings(u, consultantId, extra))
    .expect(200);
  const c = await agent
    .post(`/api/v1/lead-register/imports/${u.id}/commit`)
    .send(settings(u, consultantId, extra))
    .expect(200);
  return { upload: u, preview: p.body as ImportPreview, summary: c.body as ImportSummary };
}

async function myLeads(agent: Agent, q = ''): Promise<RegisterLeadView[]> {
  const r = await agent.get(`/api/v1/lead-register/leads?mine=true${q}`).expect(200);
  return (r.body as { rows: RegisterLeadView[] }).rows;
}

const started = new Date();
let otherNumbers: string[] = [];
let mainNumberId = '';
let orgId = '';

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const sales = await db.department.findFirstOrThrow({ where: { key: 'sales' } });
  // Numbers other test files left behind would otherwise be this business's main number.
  const others = await db.channelAccount.findMany({
    where: { kind: 'wa_number', enabled: true },
    select: { id: true },
  });
  otherNumbers = others.map((a) => a.id);
  await db.channelAccount.updateMany({
    where: { id: { in: otherNumbers } },
    data: { enabled: false },
  });
  orgId = org.id;
  const main = await db.channelAccount.create({
    data: {
      organizationId: org.id,
      branchId: branch.id,
      kind: 'wa_number',
      name: 'Register main number',
      phoneNumberId: '100200300667',
      displayPhone: '+971 4 555 0667',
      departmentId: sales.id,
    },
  });
  mainNumberId = main.id;
  admin = (await staff('lr.admin@demo.test', 'admin', 'management')).agent;
  const g = await staff('lr.gulf@demo.test', 'staff', 'sales', 'Gulf Consultant');
  gulf = g.agent;
  gulfId = g.id;
  const n = await staff('lr.nawaz@demo.test', 'staff', 'sales', 'Nawaz Consultant');
  nawaz = n.agent;
  nawazId = n.id;
  leader = (await staff('lr.leader@demo.test', 'team_leader', 'support')).agent;
  otherDeptId = (await db.department.findFirstOrThrow({ where: { key: 'support' } })).id;
});

afterAll(async () => {
  // Other test files count the business's statuses and fields: take ours away again.
  const gone = {
    where: { createdAt: { gte: started }, deletedAt: null },
    data: { deletedAt: new Date() },
  };
  await db.clientStatus.updateMany(gone);
  await db.clientField.updateMany(gone);
  await db.channelAccount.updateMany({
    where: { id: { in: otherNumbers } },
    data: { enabled: true },
  });
  await db.$disconnect();
  await app.close();
});

describe('reading registers', () => {
  it('matches the register headings to the columns, whatever their case or order', () => {
    const m = matchColumns(['status', 'MOBILE', 'Full name', 'Budget', 'e-mail', 'Lead date']);
    expect(m).toMatchObject({ status: 0, mobile: 1, name: 2, budget: 3, email: 4, date: 5 });
    expect(m.currentBusiness).toBeNull();
  });

  it('reads an Excel 97–2003 (.xls) file', () => {
    const s = readSheet('xls', readFileSync(join(fixtures, 'lead-register.xls')));
    expect(s.rows[0]).toEqual(HEAD);
    expect(s.rows[1]?.[2]).toBe('0507770101');
    expect(s.rows[2]?.[2]).toBe(971507770102);
  });

  it('writes a template with the nine columns and the status dropdown', async () => {
    const r = await admin
      .get('/api/v1/lead-register/template')
      .buffer(true)
      .parse(binary)
      .expect(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
    const files = unzipSync(new Uint8Array(r.body as Buffer));
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml'] ?? new Uint8Array());
    expect(sheet).toContain('type="list"');
    expect(sheet).toContain(
      'New,Contacted,Follow-up,Qualified,Viewing Scheduled,Negotiating,Closed Won,Closed Lost,On Hold',
    );
    const s = readSheet('xlsx', new Uint8Array(r.body as Buffer));
    expect(s.rows[0]).toEqual(HEAD);
  });
});

describe('importing for one consultant', () => {
  it('only managers and admins import; consultants never see the import', async () => {
    await gulf
      .post('/api/v1/lead-register/imports')
      .attach(
        'file',
        xlsx([[null, 'A', '0501110000', null, null, null, null, null, null]]),
        'a.xlsx',
      )
      .expect(403);
    await gulf.get('/api/v1/lead-register/imports').expect(403);
    const o = await gulf.get('/api/v1/lead-register/options').expect(200);
    expect((o.body as RegisterOptions).can.import).toBe(false);
    expect((o.body as RegisterOptions).consultants).toEqual([]);
  });

  it('lists the active consultants, without making new accounts', async () => {
    const o = (await admin.get('/api/v1/lead-register/options').expect(200))
      .body as RegisterOptions;
    const names = o.consultants.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['Gulf Consultant', 'Nawaz Consultant']));
    expect(o.countryCode).toBe('971');
    // A team leader imports only for their own department (support), not for sales.
    const l = (await leader.get('/api/v1/lead-register/options').expect(200))
      .body as RegisterOptions;
    expect(l.consultants.map((c) => c.id)).not.toContain(gulfId);
    expect(otherDeptId).toBeTruthy();
  });

  it('gives every lead of the Gulf file to Gulf and of the Nawaz file to Nawaz', async () => {
    const gulfFile = xlsx([
      [
        '2026-11-03',
        'Gulf Lead One',
        '050 777 0001',
        'g1@example.com',
        'Restaurant',
        '10 years',
        'AED 500,000',
        'Café',
        'Contacted',
      ],
      [
        '2026-11-04',
        'Gulf Lead Two',
        '+971507770002',
        null,
        'Trading',
        null,
        1250000,
        'Factory',
        'closed won',
      ],
      [null, null, null, null, null, null, null, null, null],
      [
        '2026-11-05',
        'Gulf Lead Three',
        '00971507770003',
        'g3@example.com',
        null,
        null,
        null,
        null,
        null,
      ],
    ]);
    const g = await importFile(admin, gulfFile, 'Gulf leads.xlsx', gulfId);
    expect(g.upload.rows).toBe(3); // the empty row is not a lead
    expect(g.preview.counts).toEqual({ total: 3, ready: 3, duplicate: 0, invalid: 0 });
    expect(g.summary).toMatchObject({
      total: 3,
      imported: 3,
      failed: 0,
      consultant: 'Gulf Consultant',
    });

    const nawazFile = Buffer.from(
      `${HEAD.join(',')}\n04/11/2026,Nawaz Lead One,0507770011,n1@example.com,Clinic,,"300,000",Pharmacy,Negotiating\n`,
    );
    const n = await importFile(admin, nawazFile, 'Nawaz leads.csv', nawazId);
    expect(n.summary).toMatchObject({ imported: 1, consultant: 'Nawaz Consultant' });

    const mine = await myLeads(gulf);
    expect(mine.map((l) => l.name).sort()).toEqual([
      'Gulf Lead One',
      'Gulf Lead Three',
      'Gulf Lead Two',
    ]);
    expect((await myLeads(nawaz)).map((l) => l.name)).toEqual(['Nawaz Lead One']);

    const one = mine.find((l) => l.name === 'Gulf Lead One');
    expect(one).toMatchObject({
      mobile: '050 777 0001', // kept as written
      email: 'g1@example.com',
      leadDate: '2026-11-03', // the register's date, apart from when it was imported
      currentBusiness: 'Restaurant',
      experience: '10 years',
      interest: 'Café',
      budget: 500000,
      status: { name: 'Contacted' },
      consultant: { id: gulfId },
    });
    expect(mine.find((l) => l.name === 'Gulf Lead Two')?.status?.name).toBe('Closed Won');
    expect(mine.find((l) => l.name === 'Gulf Lead Three')?.status?.name).toBe('New');
    expect(mine.find((l) => l.name === 'Gulf Lead Three')?.budget).toBeNull();

    // The chat with the customer is ready on the main number, held by Gulf.
    const conv = await db.conversation.findUniqueOrThrow({
      where: { id: one?.conversationId ?? '' },
    });
    expect(conv.assigneeId).toBe(gulfId);
    const ident = await db.contactIdentity.findFirstOrThrow({ where: { waId: '971507770001' } });
    expect(ident.contactId).toBe(one?.contactId);
    // A consultant cannot open another consultant's lead.
    await nawaz.get(`/api/v1/lead-register/leads/${one?.id ?? ''}`).expect(404);
  });

  it('reads a .xls file', async () => {
    const r = await importFile(
      admin,
      readFileSync(join(fixtures, 'lead-register.xls')),
      'register.xls',
      nawazId,
    );
    expect(r.summary).toMatchObject({ imported: 2, failed: 0 });
    const xl = (await myLeads(nawaz)).find((l) => l.name === 'Xls Investor One');
    expect(xl).toMatchObject({ leadDate: '2026-10-01', budget: 750000, mobile: '0507770101' });
  });

  it('shows statuses it does not know and asks which status they are', async () => {
    const file = xlsx([
      [null, 'Odd Status', '0507770021', null, null, null, null, null, 'Waiting for visa'],
    ]);
    const u = await upload(admin, file, 'odd.xlsx');
    const p = (
      await admin
        .post(`/api/v1/lead-register/imports/${u.id}/preview`)
        .send(settings(u, gulfId))
        .expect(200)
    ).body as ImportPreview;
    expect(p.unknownStatuses).toEqual(['Waiting for visa']);
    await admin
      .post(`/api/v1/lead-register/imports/${u.id}/commit`)
      .send(settings(u, gulfId))
      .expect(400);
    const o = (await admin.get('/api/v1/lead-register/options').expect(200))
      .body as RegisterOptions;
    const onHold = o.statuses.find((s) => s.name === 'On Hold');
    expect(o.missingStatuses).toEqual([]);
    const c = (
      await admin
        .post(`/api/v1/lead-register/imports/${u.id}/commit`)
        .send(settings(u, gulfId, { statusMap: { 'waiting for visa': onHold?.id } }))
        .expect(200)
    ).body as ImportSummary;
    expect(c.imported).toBe(1);
    expect((await myLeads(gulf)).find((l) => l.name === 'Odd Status')?.status?.name).toBe(
      'On Hold',
    );
  });

  it('fails invalid rows with their reasons and offers them as a file', async () => {
    const file = xlsx([
      ['someday', 'Bad Date', '0507770031', null, null, null, null, null, null],
      [null, 'Bad Phone', '12', null, null, null, null, null, null],
      [null, 'No Contact', null, null, null, null, null, null, null],
      [null, 'Bad Budget', '0507770032', 'not-an-email', null, null, 'flexible', null, null],
      [null, 'Good One', '0507770033', null, null, null, '2.5M', null, null],
    ]);
    const r = await importFile(admin, file, 'mixed.xlsx', gulfId);
    expect(r.preview.counts).toMatchObject({ ready: 1, invalid: 4 });
    expect(r.summary).toMatchObject({ total: 5, imported: 1, failed: 4 });
    const bad = r.preview.rows.find((x) => x.name === 'Bad Budget');
    expect(bad?.errors.join(' ')).toMatch(/Email .* not a valid address/);
    expect(bad?.errors.join(' ')).toMatch(/Budget .* not an amount/);
    expect((await myLeads(gulf)).find((l) => l.name === 'Good One')?.budget).toBe(2500000);
    const f = await admin
      .get(`/api/v1/lead-register/imports/${r.summary.id}/failed`)
      .buffer(true)
      .parse(binary)
      .expect(200);
    const s = readSheet('xlsx', new Uint8Array(f.body as Buffer));
    expect(s.rows[0]?.at(-1)).toBe('Reason');
    expect(s.rows.length).toBe(5);
    expect(String(s.rows.find((x) => x[2] === 'No Contact')?.at(-1))).toContain(
      'No mobile number or email',
    );
  });
});

describe('duplicates', () => {
  it('finds customers already in the CRM, names their consultant and never moves them', async () => {
    const file = xlsx([
      [
        null,
        'Gulf Lead One again',
        '+971 50 777 0001',
        null,
        'Hotel',
        null,
        900000,
        'Resort',
        'Qualified',
      ],
      [null, 'By email', null, 'N1@example.com', null, null, null, 'Second clinic', null],
      [null, 'Twice in file', '0507770041', null, null, null, null, null, null],
      [null, 'Twice in file', '0507770041', null, null, null, null, null, null],
    ]);
    const u = await upload(admin, file, 'nawaz-dupes.xlsx');
    const p = (
      await admin
        .post(`/api/v1/lead-register/imports/${u.id}/preview`)
        .send(settings(u, nawazId))
        .expect(200)
    ).body as ImportPreview;
    const first = p.rows[0];
    expect(first?.state).toBe('duplicate');
    expect(first?.existing).toMatchObject({
      consultant: 'Gulf Consultant',
      on: 'mobile',
      status: 'Contacted',
    });
    expect(p.rows[1]?.existing).toMatchObject({ consultant: 'Nawaz Consultant', on: 'email' });
    expect(p.rows[3]?.existing?.inFile).toBe(p.rows[2]?.row);

    // Row 2 updates (status not replaced: never without asking), row 3 is a separate opportunity.
    const c = (
      await admin
        .post(`/api/v1/lead-register/imports/${u.id}/commit`)
        .send(
          settings(u, nawazId, {
            actions: { [String(first?.row)]: 'update', [String(p.rows[1]?.row)]: 'separate' },
          }),
        )
        .expect(200)
    ).body as ImportSummary;
    expect(c).toMatchObject({ imported: 1, updated: 1, separate: 1, duplicates: 3, skipped: 1 });

    const g1 = (await myLeads(gulf)).find((l) => l.mobile === '050 777 0001');
    expect(g1).toMatchObject({
      name: 'Gulf Lead One again',
      currentBusiness: 'Hotel',
      budget: 900000,
      status: { name: 'Contacted' }, // kept
      consultant: { id: gulfId }, // still Gulf's
    });
    expect((await myLeads(nawaz)).filter((l) => l.email === 'n1@example.com')).toHaveLength(2);
  });

  it('adds nothing when the same file is uploaded again', async () => {
    const file = xlsx([
      [
        '2026-11-03',
        'Gulf Lead One',
        '050 777 0001',
        'g1@example.com',
        null,
        null,
        null,
        null,
        null,
      ],
      ['2026-11-04', 'Gulf Lead Two', '+971507770002', null, null, null, null, null, null],
    ]);
    await importFile(admin, file, 'again.xlsx', gulfId);
    const before = await db.leadIntake.count();
    const u = await upload(admin, file, 'again.xlsx');
    expect(u.importedBefore).not.toBeNull();
    const c = (
      await admin
        .post(`/api/v1/lead-register/imports/${u.id}/commit`)
        .send(settings(u, gulfId))
        .expect(200)
    ).body as ImportSummary;
    expect(c).toMatchObject({ imported: 0, duplicates: 2, skipped: 2 });
    expect(await db.leadIntake.count()).toBe(before);
    await admin
      .post(`/api/v1/lead-register/imports/${u.id}/commit`)
      .send(settings(u, gulfId))
      .expect(409);
  });
});

describe('working the leads', () => {
  it('lets the consultant change status and details, with the history', async () => {
    const lead = (await myLeads(gulf)).find((l) => l.name === 'Gulf Lead Three');
    const o = (await gulf.get('/api/v1/lead-register/options').expect(200)).body as RegisterOptions;
    const qualified = o.statuses.find((s) => s.name === 'Qualified');
    const r = await gulf
      .patch(`/api/v1/lead-register/leads/${lead?.id ?? ''}`)
      .send({
        statusId: qualified?.id,
        budget: 400000,
        interest: 'Gym',
        email: 'g3new@example.com',
      })
      .expect(200);
    expect(r.body as RegisterLeadView).toMatchObject({
      status: { name: 'Qualified' },
      budget: 400000,
      interest: 'Gym',
      email: 'g3new@example.com',
    });
    await nawaz
      .patch(`/api/v1/lead-register/leads/${lead?.id ?? ''}`)
      .send({ budget: 1 })
      .expect(404);
    const h = (await gulf.get(`/api/v1/lead-register/leads/${lead?.id ?? ''}/activity`).expect(200))
      .body as RegisterActivityView[];
    expect(h.map((e) => e.kind)).toEqual(expect.arrayContaining(['status', 'assigned']));
    expect(h.find((e) => e.kind === 'status' && e.to === 'Qualified')?.from).toBe('New');
    expect(h.find((e) => e.kind === 'assigned')).toMatchObject({
      method: 'import',
      to: 'Gulf Consultant',
    });
  });

  it('filters by status, budget, business and mobile', async () => {
    const o = (await admin.get('/api/v1/lead-register/options').expect(200))
      .body as RegisterOptions;
    const won = o.statuses.find((s) => s.name === 'Closed Won');
    const all = (
      await admin.get(`/api/v1/lead-register/leads?statusId=${won?.id ?? ''}`).expect(200)
    ).body as { rows: RegisterLeadView[] };
    expect(all.rows.map((l) => l.name)).toContain('Gulf Lead Two');
    const rich = (await admin.get('/api/v1/lead-register/leads?budgetMin=1000000').expect(200))
      .body as {
      rows: RegisterLeadView[];
    };
    expect(rich.rows.every((l) => (l.budget ?? 0) >= 1_000_000)).toBe(true);
    const biz = (await admin.get('/api/v1/lead-register/leads?business=hot').expect(200)).body as {
      rows: RegisterLeadView[];
    };
    expect(biz.rows.map((l) => l.name)).toEqual(['Gulf Lead One again']);
    const mob = (await admin.get('/api/v1/lead-register/leads?mobile=0507770011').expect(200))
      .body as {
      rows: RegisterLeadView[];
    };
    expect(mob.rows.map((l) => l.name)).toContain('Nawaz Lead One');
    const byConsultant = (
      await admin.get(`/api/v1/lead-register/leads?consultantId=${nawazId}`).expect(200)
    ).body as { rows: RegisterLeadView[] };
    expect(byConsultant.rows.every((l) => l.consultant?.id === nawazId)).toBe(true);
    // A consultant asking for everything still gets only their own.
    const g = (await gulf.get('/api/v1/lead-register/leads').expect(200)).body as {
      rows: RegisterLeadView[];
    };
    expect(g.rows.every((l) => l.consultant?.id === gulfId)).toBe(true);
  });

  it('exports in the register format: everyone for admins, their own for consultants', async () => {
    const a = await admin
      .get('/api/v1/lead-register/export')
      .buffer(true)
      .parse(binary)
      .expect(200);
    const rows = readSheet('xlsx', new Uint8Array(a.body as Buffer)).rows;
    expect(rows[0]).toEqual(HEAD);
    const names = rows.map((r) => r[1]);
    expect(names).toEqual(expect.arrayContaining(['Gulf Lead Two', 'Nawaz Lead One']));
    const two = rows.find((r) => r[1] === 'Gulf Lead Two');
    expect(two?.[2]).toBe('+971507770002');
    expect(two?.[8]).toBe('Closed Won');
    const g = await gulf.get('/api/v1/lead-register/export').buffer(true).parse(binary).expect(200);
    const gNames = readSheet('xlsx', new Uint8Array(g.body as Buffer)).rows.map((r) => r[1]);
    expect(gNames).toContain('Gulf Lead Two');
    expect(gNames).not.toContain('Nawaz Lead One');
  });

  it('keeps an import history with who uploaded it and for whom', async () => {
    const h = (await admin.get('/api/v1/lead-register/imports').expect(200)).body as {
      rows: ImportSummary[];
    };
    const gulfImport = h.rows.find((r) => r.fileName === 'Gulf leads.xlsx');
    expect(gulfImport).toMatchObject({ consultant: 'Gulf Consultant', imported: 3, total: 3 });
    expect(gulfImport?.uploadedBy).toBe('lr.admin');
  });

  it('adds a lead by hand and refuses a customer already in the CRM', async () => {
    const r = await gulf
      .post('/api/v1/lead-register/leads')
      .send({ name: 'Walk In', mobile: '0507770099', interest: 'Laundry', budget: 150000 })
      .expect(201);
    expect(r.body as RegisterLeadView).toMatchObject({
      name: 'Walk In',
      consultant: { id: gulfId },
      interest: 'Laundry',
    });
    await gulf
      .post('/api/v1/lead-register/leads')
      .send({ name: 'Walk In', mobile: '+971 50 777 0099' })
      .expect(409);
  });

  it('shows leads without a chat on the client board, then opens their chat once a number is connected', async () => {
    await db.channelAccount.update({ where: { id: mainNumberId }, data: { enabled: false } });
    let lead: RegisterLeadView;
    try {
      lead = (
        await nawaz
          .post('/api/v1/lead-register/leads')
          .send({ name: 'No Number Yet', mobile: '0507770088', budget: 90000 })
          .expect(201)
      ).body as RegisterLeadView;
      expect(lead.conversationId).toBeNull();
      const cards = (await nawaz.get('/api/v1/lead-register/board-cards').expect(200))
        .body as ClientCard[];
      expect(cards.find((c) => c.name === 'No Number Yet')).toMatchObject({
        conversationId: null,
        leadId: lead.id,
        consultant: { id: nawazId },
        deal: { valueMinor: 9_000_000, currency: 'AED' },
      });
      const others = (await gulf.get('/api/v1/lead-register/board-cards').expect(200))
        .body as ClientCard[];
      expect(others.map((c) => c.name)).not.toContain('No Number Yet');
      const noChat = (await admin.get('/api/v1/lead-register/leads?chat=none').expect(200))
        .body as { rows: RegisterLeadView[] };
      expect(noChat.rows.map((l) => l.name)).toContain('No Number Yet');
      expect(noChat.rows.every((l) => l.conversationId === null)).toBe(true);
    } finally {
      await db.channelAccount.update({ where: { id: mainNumberId }, data: { enabled: true } });
    }
    await app.get(LeadChatsService).attach(orgId);
    const after = (await nawaz.get(`/api/v1/lead-register/leads/${lead.id}`).expect(200))
      .body as RegisterLeadView;
    expect(after.conversationId).not.toBeNull();
    const chat = await db.conversation.findUniqueOrThrow({
      where: { id: after.conversationId ?? '' },
    });
    expect(chat).toMatchObject({ channelAccountId: mainNumberId, assigneeId: nawazId });
    const cards = (await nawaz.get('/api/v1/lead-register/board-cards').expect(200))
      .body as ClientCard[];
    expect(cards.map((c) => c.name)).not.toContain('No Number Yet');
    const board = (await nawaz.get('/api/v1/inbox/client-board').expect(200)).body as {
      cards: ClientCard[];
    };
    expect(board.cards.find((c) => c.name === 'No Number Yet')?.conversationId).toBe(chat.id);
  });
});

function binary(res: Response, cb: (err: Error | null, body: Buffer) => void): void {
  const chunks: Buffer[] = [];
  const stream = res as unknown as NodeJS.ReadableStream;
  stream.on('data', (c: Buffer) => chunks.push(c));
  stream.on('end', () => {
    cb(null, Buffer.concat(chunks));
  });
}
