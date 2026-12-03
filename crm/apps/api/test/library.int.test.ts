import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import type { ForwardResult, LibraryFileView, LibraryListing } from '@flydesk/shared';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/** The team's shared Files page (ADR 0039). */
const PASSWORD = 'a long enough password 1';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

let app: INestApplication;
let db: PrismaClient;
let manager: Agent;
let exec: Agent;
let other: Agent;

async function staff(email: string, roleKey: string, departmentKey: string): Promise<Agent> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const dept = await db.department.findFirstOrThrow({ where: { key: departmentKey } });
  await db.user.create({
    data: {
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
  return (await signInAndEnroll(app, email, PASSWORD)).agent;
}

const listing = async (a: Agent, query: Record<string, string> = {}) =>
  (await a.get('/api/v1/library').query(query).expect(200)).body as LibraryListing;

const folder = async (a: Agent, body: Record<string, unknown>) =>
  ((await a.post('/api/v1/library/folders').send(body).expect(201)).body as { id: string }).id;

const upload = (a: Agent, name: string, bytes: Buffer, type: string, folderId?: string) => {
  const r = a
    .post('/api/v1/library/files')
    .attach('file', bytes, { filename: name, contentType: type });
  return folderId ? r.field('folderId', folderId) : r;
};

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  manager = await staff('lib.manager@demo.test', 'team_leader', 'finance');
  exec = await staff('lib.exec@demo.test', 'staff', 'finance');
  other = await staff('lib.other@demo.test', 'staff', 'finance');
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
});

describe('files page', () => {
  let brochures = '';
  let privateFolder = '';
  let pdf: LibraryFileView;

  it('folders like on a computer; names unique per folder', async () => {
    brochures = await folder(exec, { name: 'Brochures' });
    await folder(exec, { name: 'Price lists', parentId: brochures });
    await exec.post('/api/v1/library/folders').send({ name: 'brochures' }).expect(400);
    await exec.post('/api/v1/library/folders').send({ name: 'a/b' }).expect(400);
    // Only managers make managers-only folders.
    await exec
      .post('/api/v1/library/folders')
      .send({ name: 'Contracts', managersOnly: true })
      .expect(403);
    privateFolder = await folder(manager, { name: 'Contracts', managersOnly: true });
    const top = await listing(exec);
    const names = top.folders.map((f) => f.name);
    expect(names).toContain('Brochures');
    expect(names).not.toContain('Contracts');
    expect((await listing(manager)).folders.map((f) => f.name)).toContain('Contracts');
    await exec.get('/api/v1/library').query({ folderId: privateFolder }).expect(404);
  });

  it('uploads, lists with the breadcrumb path, keeps Arabic names, previews and downloads', async () => {
    const res = await upload(exec, 'كتيب الشركة.pdf', PDF, 'application/pdf', brochures).expect(
      201,
    );
    pdf = res.body as LibraryFileView;
    expect(pdf).toMatchObject({ name: 'كتيب الشركة.pdf', sendable: true, canEdit: true });
    const inside = await listing(exec, { folderId: brochures });
    expect(inside.path.map((p) => p.name)).toEqual(['Brochures']);
    expect(inside.folders.map((f) => f.name)).toEqual(['Price lists']);
    expect(inside.files.map((f) => f.name)).toEqual(['كتيب الشركة.pdf']);
    const view = await exec.get(`/api/v1/library/files/${pdf.id}/content`).expect(200);
    expect(view.headers['content-type']).toBe('application/pdf');
    expect(view.headers['content-disposition']).toMatch(/^inline/);
    const dl = await exec.get(`/api/v1/library/files/${pdf.id}/content?download=1`).expect(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment/);
    expect((await listing(other, { search: 'كتيب' })).files.map((f) => f.id)).toEqual([pdf.id]);
    const audit = await db.auditLog.findFirst({
      where: { action: 'library.file_uploaded', entityId: pdf.id },
    });
    expect(audit).not.toBeNull();
  });

  it('files in managers-only folders stay hidden from staff, even by search or id', async () => {
    const secret = (
      await upload(manager, 'secret-contract.pdf', PDF, 'application/pdf', privateFolder).expect(
        201,
      )
    ).body as LibraryFileView;
    expect((await listing(exec, { search: 'secret' })).files).toEqual([]);
    await exec.get(`/api/v1/library/files/${secret.id}/content`).expect(404);
    await manager.get(`/api/v1/library/files/${secret.id}/content`).expect(200);
  });

  it('only the uploader or a manager changes a file; folders cannot go inside themselves', async () => {
    await other.patch(`/api/v1/library/files/${pdf.id}`).send({ name: 'x.pdf' }).expect(403);
    await exec.patch(`/api/v1/library/files/${pdf.id}`).send({ folderId: null }).expect(204);
    expect((await listing(exec)).files.map((f) => f.id)).toContain(pdf.id);
    const sub = (await listing(exec, { folderId: brochures })).folders[0]?.id ?? '';
    await exec.patch(`/api/v1/library/folders/${brochures}`).send({ parentId: sub }).expect(400);
    // A non-empty folder cannot be deleted.
    await exec.delete(`/api/v1/library/folders/${brochures}`).expect(409);
  });

  it('share inside: refuses files WhatsApp does not take, and chats the sender cannot reach', async () => {
    const zip = (
      await upload(exec, 'bundle.zip', Buffer.from('PK\u0003\u0004'), 'application/zip').expect(201)
    ).body as LibraryFileView;
    expect(zip.sendable).toBe(false);
    await exec
      .post(`/api/v1/library/files/${zip.id}/send`)
      .send({ conversationIds: [crypto.randomUUID()], clientId: crypto.randomUUID() })
      .expect(400);
    const r = (
      await exec
        .post(`/api/v1/library/files/${pdf.id}/send`)
        .send({ conversationIds: [crypto.randomUUID()], clientId: crypto.randomUUID() })
        .expect(201)
    ).body as ForwardResult;
    expect(r.results).toHaveLength(1);
    expect(r.results[0]?.ok).toBe(false);
  });

  it('deleting hides the file but keeps it for chats that received it', async () => {
    await exec.delete(`/api/v1/library/files/${pdf.id}`).expect(204);
    expect((await listing(exec)).files.map((f) => f.id)).not.toContain(pdf.id);
    await exec.get(`/api/v1/library/files/${pdf.id}/content`).expect(404);
    const row = await db.libraryFile.findUniqueOrThrow({ where: { id: pdf.id } });
    expect(row.deletedAt).not.toBeNull();
  });
});
