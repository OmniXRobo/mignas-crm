import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, parseKeyring, type PrismaClient } from '@flydesk/db';
import {
  downloadPendingMedia,
  type MediaDeps,
  ObjectStore,
  processWebhookInbox,
  signMetaPayload,
} from '@flydesk/inbox';
import type {
  ChatFileView,
  ConversationSummary,
  ForwardResult,
  MessagePage,
  MessageView,
  QuickReplyView,
} from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Chat files, voice notes, locations, forwarding and quick replies over real HTTP, with real
 * object storage (MinIO) and a stand-in for graph.facebook.com.
 */
const PASSWORD = 'a long enough password 1';
const APP_ID = '1234567890123';
const APP_SECRET = 'abcdef0123456789abcdef0123456789';
const TOKEN = 'EAAG-good-system-user-token-000000';
const WABA = '500600700822';
const PHONE_ID = '100200300422';

/** A tiny valid JPEG (1×1). */
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);
const INBOUND_BYTES = Buffer.from('inbound photo bytes from WhatsApp');

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let graphUrl = '';
let exec1: Agent;
let visaExec: Agent;
let manager: Agent;
let founder: Agent;
const sent: Record<string, unknown>[] = [];
/** Meta refuses free text to this number: outside the 24-hour window (ADR 0055). */
let refuseTo: string | null = null;
const uploads: { type: string; fileName: string; bytes: Buffer }[] = [];
let seq = 0;

function startGraph(): Promise<string> {
  graph = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = req.url ?? '';
      const raw = Buffer.concat(chunks);
      // The download URL Meta hands out; needs the token too.
      if (url.startsWith('/files/')) {
        if (req.headers.authorization !== `Bearer ${TOKEN}`) {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'image/jpeg' }).end(INBOUND_BYTES);
        return;
      }
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        send(401, { error: { message: 'Invalid OAuth access token', code: 190 } });
        return;
      }
      if (req.method === 'GET' && url === `/v25.0/${PHONE_ID}`) {
        send(200, {
          id: PHONE_ID,
          display_phone_number: '+971 4 555 0122',
          verified_name: 'Mignas LLC',
        });
        return;
      }
      if (url === `/v25.0/${WABA}/subscribed_apps`) {
        send(
          200,
          req.method === 'POST'
            ? { success: true }
            : { data: [{ whatsapp_business_api_data: { id: APP_ID, name: 'FlyDesk' } }] },
        );
        return;
      }
      if (req.method === 'GET' && url.startsWith('/v25.0/MEDIA-IN-')) {
        if (url.startsWith('/v25.0/MEDIA-IN-GONE')) {
          send(404, { error: { message: 'Media not found', code: 100 } });
          return;
        }
        send(200, {
          url: `${graphUrl}/files/${url.slice(7)}`,
          mime_type: 'image/jpeg',
          sha256: createHash('sha256').update(INBOUND_BYTES).digest('hex'),
          file_size: INBOUND_BYTES.byteLength,
          id: url.slice(7),
        });
        return;
      }
      if (req.method === 'POST' && url === `/v25.0/${PHONE_ID}/media`) {
        // Multipart: pull out the type field and the file part.
        const text = raw.toString('latin1');
        const type = /name="type"\r\n\r\n([^\r]*)/.exec(text)?.[1] ?? '';
        const fileName = /name="file"; filename="([^"]*)"/.exec(text)?.[1] ?? '';
        const start = text.indexOf('\r\n\r\n', text.indexOf('name="file"')) + 4;
        const end = text.lastIndexOf('\r\n--');
        uploads.push({ type, fileName, bytes: raw.subarray(start, end) });
        seq += 1;
        send(200, { id: `MEDIA-OUT-${String(seq)}` });
        return;
      }
      if (req.method === 'POST' && url === `/v25.0/${PHONE_ID}/messages`) {
        const body = JSON.parse(raw.toString()) as Record<string, unknown>;
        sent.push(body);
        if (refuseTo && body.to === refuseTo && body.type !== 'template') {
          send(400, { error: { message: 'Re-engagement message', code: 131047 } });
          return;
        }
        seq += 1;
        send(200, { messages: [{ id: `wamid.MOUT${String(seq)}` }] });
        return;
      }
      send(404, { error: { message: 'Unknown path', code: 100 } });
    });
  });
  return new Promise((resolve) => {
    graph.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((graph.address() as AddressInfo).port)}`);
    });
  });
}

async function staff(email: string, roleKey: string, departmentKey?: string): Promise<Agent> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const dept = departmentKey
    ? await db.department.findFirstOrThrow({ where: { key: departmentKey } })
    : null;
  await db.user.upsert({
    where: { organizationId_email: { organizationId: org.id, email } },
    update: {},
    create: {
      organizationId: org.id,
      branchId: branch.id,
      departmentId: dept?.id ?? null,
      email,
      displayName: email.split('@')[0] ?? email,
      status: 'active',
      passwordHash: await hashPassword(PASSWORD),
      roles: { create: { roleId: role.id } },
    },
  });
  return (await signInAndEnroll(app, email, PASSWORD)).agent;
}

const meta = () => request(app.getHttpServer() as never);
let ts = 1_790_100_000;

async function inbound(
  from: string,
  name: string,
  wamid: string,
  message: Record<string, unknown>,
) {
  ts += 60;
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: WABA,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '97145550122', phone_number_id: PHONE_ID },
              contacts: [{ profile: { name }, wa_id: from }],
              messages: [{ from, id: wamid, timestamp: String(ts), ...message }],
            },
          },
        ],
      },
    ],
  });
  await meta()
    .post('/api/v1/webhooks/meta')
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signMetaPayload(payload, APP_SECRET))
    .send(payload)
    .expect(200);
  const rows = await db.webhookInbox.findMany({ where: { processedAt: null } });
  for (const r of rows) await processWebhookInbox(db, r.id);
}

let media: MediaDeps;
let omar = '';
let lina = '';

beforeAll(async () => {
  graphUrl = await startGraph();
  applyTestEnv({ META_GRAPH_BASE_URL: graphUrl, WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = await staff('md.founder@demo.test', 'founder');
  exec1 = await staff('md.exec1@demo.test', 'staff', 'sales');
  visaExec = await staff('md.visa@demo.test', 'staff', 'support');
  manager = await staff('md.manager@demo.test', 'team_leader', 'sales');
  await founder
    .put('/api/v1/whatsapp/app')
    .send({ appId: APP_ID, appSecret: APP_SECRET })
    .expect(204);
  await founder
    .post('/api/v1/whatsapp/accounts')
    .send({
      name: 'Media test number',
      wabaId: WABA,
      phoneNumberId: PHONE_ID,
      accessToken: TOKEN,
      departmentKey: 'sales',
    })
    .expect(201);
  media = {
    prisma: db,
    store: new ObjectStore({
      endpoint: inject('s3Endpoint'),
      region: 'us-east-1',
      accessKey: 'flydesk-test',
      secretKey: 'flydesk-test-secret',
      bucket: 'flydesk-media',
    }),
    keyring: parseKeyring(`1:${inject('encryptionKey')}`, 1),
    graphBase: graphUrl,
    graphVersion: 'v25.0',
    clamav: null,
  };
  await inbound('971502220001', 'Omar Haddad', 'wamid.MD-O1', {
    type: 'image',
    image: { id: 'MEDIA-IN-1', mime_type: 'image/jpeg', caption: 'My passport' },
  });
  await inbound('971502220002', 'Lina Saad', 'wamid.MD-L1', { type: 'text', text: { body: 'Hi' } });
  const convs = await db.conversation.findMany({
    where: { channelAccount: { phoneNumberId: PHONE_ID } },
    include: { contact: true },
  });
  omar = convs.find((c) => c.contact.displayName === 'Omar Haddad')?.id ?? '';
  lina = convs.find((c) => c.contact.displayName === 'Lina Saad')?.id ?? '';
  for (const id of [omar, lina])
    await db.conversation.update({ where: { id }, data: { lastInboundAt: new Date() } });
});

afterAll(async () => {
  media.store.destroy();
  await db.$disconnect();
  await app.close();
  await new Promise((r) => graph.close(r));
});

const messages = async (a: Agent, id: string) =>
  ((await a.get(`/api/v1/inbox/conversations/${id}/messages`).expect(200)).body as MessagePage)
    .messages;

describe('inbound files', () => {
  let fileId = '';

  it('shows as not saved until the worker copies it, then opens in the page', async () => {
    const before = (await messages(exec1, omar))[0];
    expect(before?.attachments[0]?.status).toBe('pending');
    const r = await downloadPendingMedia(media);
    expect(r.stored).toBe(1);
    const after = (await messages(exec1, omar))[0];
    expect(after?.content).toMatchObject({ kind: 'image', caption: 'My passport' });
    fileId = after?.attachments[0]?.id ?? '';
    expect(after?.attachments[0]).toMatchObject({
      status: 'stored',
      fileSize: INBOUND_BYTES.byteLength,
    });
    const res = await exec1.get(`/api/v1/inbox/files/${fileId}`).buffer(true).expect(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['content-disposition']).toMatch(/^inline/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.from(res.body as Buffer).equals(INBOUND_BYTES)).toBe(true);
  });

  it('downloads on request and supports ranges for audio and video seeking', async () => {
    const dl = await exec1.get(`/api/v1/inbox/files/${fileId}?download=1`).expect(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment/);
    expect(dl.headers['content-type']).toBe('application/octet-stream');
    const part = await exec1
      .get(`/api/v1/inbox/files/${fileId}`)
      .set('Range', 'bytes=0-6')
      .buffer(true)
      .expect(206);
    expect(Buffer.from(part.body as Buffer).toString()).toBe('inbound');
  });

  it('is private to people who can see the chat', async () => {
    await visaExec.get(`/api/v1/inbox/files/${fileId}`).expect(404);
    await request(app.getHttpServer() as never)
      .get(`/api/v1/inbox/files/${fileId}`)
      .expect(401);
  });

  it('a file WhatsApp no longer has is marked failed, not retried forever', async () => {
    await inbound('971502220001', 'Omar Haddad', 'wamid.MD-O2', {
      type: 'document',
      document: { id: 'MEDIA-IN-GONE', mime_type: 'application/pdf', filename: 'old.pdf' },
    });
    const r = await downloadPendingMedia(media);
    expect(r.failed).toBe(1);
    const last = (await messages(exec1, omar)).at(-1);
    expect(last?.attachments[0]?.status).toBe('failed');
  });
});

describe('sending files', () => {
  it('sends a photo with a caption', async () => {
    const m = (
      await exec1
        .post(`/api/v1/inbox/conversations/${omar}/media`)
        .field('clientId', randomUUID())
        .field('caption', 'Your visa copy')
        .attach('file', JPEG, { filename: 'visa.jpg', contentType: 'image/jpeg' })
        .expect(201)
    ).body as MessageView;
    expect(m).toMatchObject({
      status: 'sent',
      type: 'image',
      content: { kind: 'image', caption: 'Your visa copy', fileName: 'visa.jpg' },
    });
    expect(m.attachments[0]?.status).toBe('stored');
    const up = uploads.at(-1);
    expect(up?.type).toBe('image/jpeg');
    expect(up?.bytes.equals(JPEG)).toBe(true);
    expect(sent.at(-1)).toMatchObject({
      type: 'image',
      to: '971502220001',
      image: { id: expect.stringMatching(/^MEDIA-OUT-/) as string, caption: 'Your visa copy' },
    });
    const file = await exec1
      .get(`/api/v1/inbox/files/${m.attachments[0]?.id ?? ''}`)
      .buffer(true)
      .expect(200);
    expect(Buffer.from(file.body as Buffer).equals(JPEG)).toBe(true);
  });

  it('sends a PDF as a document with its name', async () => {
    const pdf = Buffer.from('%PDF-1.4\n% test\n');
    await exec1
      .post(`/api/v1/inbox/conversations/${omar}/media`)
      .field('clientId', randomUUID())
      .attach('file', pdf, { filename: 'Invoice 42.pdf', contentType: 'application/pdf' })
      .expect(201);
    expect(sent.at(-1)).toMatchObject({
      type: 'document',
      document: { filename: 'Invoice 42.pdf' },
    });
  });

  it('refuses files WhatsApp would refuse, with a plain reason', async () => {
    const zip = await exec1
      .post(`/api/v1/inbox/conversations/${omar}/media`)
      .field('clientId', randomUUID())
      .attach('file', Buffer.from('PK'), { filename: 'a.zip', contentType: 'application/zip' })
      .expect(400);
    expect(JSON.stringify(zip.body)).toContain('WhatsApp does not accept this type of file.');
    const big = await exec1
      .post(`/api/v1/inbox/conversations/${omar}/media`)
      .field('clientId', randomUUID())
      .attach('file', Buffer.alloc(6 * 1024 * 1024), {
        filename: 'big.png',
        contentType: 'image/png',
      })
      .expect(400);
    expect(JSON.stringify(big.body)).toContain('up to 5 MB');
  });

  it('turns a browser recording into a WhatsApp voice message', async () => {
    const webm = execFileSync('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-c:a',
      'libopus',
      '-f',
      'webm',
      'pipe:1',
    ]);
    const m = (
      await exec1
        .post(`/api/v1/inbox/conversations/${omar}/media`)
        .field('clientId', randomUUID())
        .field('voice', 'true')
        .attach('file', webm, { filename: 'recording.webm', contentType: 'audio/webm;codecs=opus' })
        .expect(201)
    ).body as MessageView;
    expect(m.content).toMatchObject({ kind: 'audio', voice: true, mimeType: 'audio/ogg' });
    const up = uploads.at(-1);
    expect(up?.type).toBe('audio/ogg');
    expect(up?.bytes.subarray(0, 4).toString()).toBe('OggS');
    expect(sent.at(-1)).toMatchObject({ type: 'audio', audio: { voice: true } });
  });

  it('shares a location', async () => {
    const m = (
      await exec1
        .post(`/api/v1/inbox/conversations/${omar}/location`)
        .send({
          clientId: randomUUID(),
          latitude: 25.2048,
          longitude: 55.2708,
          name: 'Mignas office',
          address: 'Deira, Dubai',
        })
        .expect(201)
    ).body as MessageView;
    expect(m.content).toMatchObject({ kind: 'location', name: 'Mignas office' });
    expect(sent.at(-1)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '971502220001',
      type: 'location',
      location: {
        latitude: 25.2048,
        longitude: 55.2708,
        name: 'Mignas office',
        address: 'Deira, Dubai',
      },
    });
  });

  it('lists the chat’s files for the contact panel', async () => {
    const files = (await exec1.get(`/api/v1/inbox/conversations/${omar}/files`).expect(200))
      .body as ChatFileView[];
    expect(files.map((f) => f.kind).sort()).toEqual([
      'audio',
      'document',
      'document',
      'image',
      'image',
    ]);
  });
});

describe('forwarding', () => {
  it('forwards a photo and a text to another chat, once per click', async () => {
    const msgs = await messages(exec1, omar);
    const photo = msgs.find((m) => m.content.kind === 'image' && m.direction === 'outbound');
    const clientId = randomUUID();
    const before = uploads.length;
    const r = (
      await exec1
        .post(`/api/v1/inbox/messages/${photo?.id ?? ''}/forward`)
        .send({ conversationIds: [lina], clientId })
        .expect(200)
    ).body as ForwardResult;
    expect(r.results).toEqual([{ conversationId: lina, ok: true, error: null }]);
    expect(uploads.length).toBe(before + 1);
    expect(sent.at(-1)).toMatchObject({ to: '971502220002', type: 'image' });
    // Same click again: nothing new goes to WhatsApp.
    const count = sent.length;
    await exec1
      .post(`/api/v1/inbox/messages/${photo?.id ?? ''}/forward`)
      .send({ conversationIds: [lina], clientId })
      .expect(200);
    expect(sent.length).toBe(count);
    const linaMsgs = await messages(exec1, lina);
    expect(linaMsgs.at(-1)).toMatchObject({ type: 'image', status: 'sent' });
    // This chat's only: other test files forward in the same database.
    const audit = await db.auditLog.count({
      where: { action: 'conversation.message_forwarded', entityId: lina },
    });
    expect(audit).toBe(1);
  });

  it('reports chats that cannot receive it instead of failing everything', async () => {
    const text = (await messages(exec1, lina)).find((m) => m.content.kind === 'text');
    await db.conversation.update({
      where: { id: omar },
      data: { lastInboundAt: new Date(Date.now() - 48 * 3600_000) },
    });
    // The CRM sends; Meta refuses outside the window (ADR 0055).
    refuseTo = '971502220001';
    const r = (
      await exec1
        .post(`/api/v1/inbox/messages/${text?.id ?? ''}/forward`)
        .send({ conversationIds: [omar], clientId: randomUUID() })
        .expect(200)
    ).body as ForwardResult;
    expect(r.results[0]).toMatchObject({ ok: false });
    expect(r.results[0]?.error).toMatch(/24 hours/);
    refuseTo = null;
    await db.conversation.update({ where: { id: omar }, data: { lastInboundAt: new Date() } });
  });

  it('cannot forward from a chat the user cannot see', async () => {
    const text = (await messages(exec1, lina)).find((m) => m.content.kind === 'text');
    await visaExec
      .post(`/api/v1/inbox/messages/${text?.id ?? ''}/forward`)
      .send({ conversationIds: [lina], clientId: randomUUID() })
      .expect(404);
  });
});

describe('quick replies', () => {
  it('managers keep the list; everyone who replies can use it', async () => {
    await exec1
      .post('/api/v1/inbox/quick-replies')
      .send({ shortcut: 'hello', body: 'Hello!' })
      .expect(403);
    const { id } = (
      await manager
        .post('/api/v1/inbox/quick-replies')
        .send({ shortcut: 'Docs', body: 'Please send a copy of your passport and a photo.' })
        .expect(201)
    ).body as { id: string };
    await manager
      .post('/api/v1/inbox/quick-replies')
      .send({ shortcut: 'docs', body: 'Again' })
      .expect(400);
    await manager
      .post('/api/v1/inbox/quick-replies')
      .send({ shortcut: 'two words', body: 'x' })
      .expect(400);
    await manager
      .put(`/api/v1/inbox/quick-replies/${id}`)
      .send({ shortcut: 'docs', body: 'Please send your passport copy.' })
      .expect(204);
    const list = (await exec1.get('/api/v1/inbox/quick-replies').expect(200))
      .body as QuickReplyView[];
    expect(list).toEqual([
      expect.objectContaining({ shortcut: 'docs', body: 'Please send your passport copy.' }),
    ]);
    await manager.delete(`/api/v1/inbox/quick-replies/${id}`).expect(204);
    // The shortcut is free again once deleted.
    await manager
      .post('/api/v1/inbox/quick-replies')
      .send({ shortcut: 'docs', body: 'New text' })
      .expect(201);
    const actions = (
      await db.auditLog.findMany({ where: { entityType: 'quick_reply' }, select: { action: true } })
    ).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining(['quick_reply.created', 'quick_reply.updated', 'quick_reply.deleted']),
    );
  });

  it('the list preview never shows an empty line for a file', async () => {
    const list = (
      await exec1.get('/api/v1/inbox/conversations').query({ search: 'Omar' }).expect(200)
    ).body as ConversationSummary[];
    expect(list[0]?.lastMessageKind).toBeTruthy();
  });
});
