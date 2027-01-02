import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import type {
  MailFolderView,
  MailList,
  MailMessageView,
  MailSendResult,
  MailServerView,
  MyMailboxView,
} from '@flydesk/shared';
import { crc32, deflateSync } from 'node:zlib';
import { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';
import { MAIL_USERS } from './mail-users.js';

/**
 * Company email (ADR 0065) against a real IMAP and SMTP server (GreenMail, TLS): an administrator
 * sets the mail server, consultants connect their own mailboxes, send to each other with
 * attachments, read, reply, search and delete; nobody reaches anyone else's mail.
 */
const PASSWORD = 'a long enough password 1';

let app: INestApplication;
let db: PrismaClient;
let admin: Agent;
let amira: Agent;
let omar: Agent;
let omarId = '';

async function staff(email: string, roleKey: string): Promise<{ agent: Agent; id: string }> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const user = await db.user.upsert({
    where: { organizationId_email: { organizationId: org.id, email } },
    update: {},
    create: {
      organizationId: org.id,
      branchId: branch.id,
      email,
      displayName: email.split('@')[0] ?? email,
      status: 'active',
      passwordHash: await hashPassword(PASSWORD),
      roles: { create: { roleId: role.id } },
    },
  });
  return { agent: (await signInAndEnroll(app, email, PASSWORD)).agent, id: user.id };
}

/** GreenMail starts with INBOX only; real servers (Hostinger) have Sent and Trash. */
async function makeFolders(user: { address: string; password: string }): Promise<void> {
  const client = new ImapFlow({
    host: inject('mailHost'),
    port: inject('imapsPort'),
    secure: true,
    auth: { user: user.address, pass: user.password },
    logger: false,
    tls: { rejectUnauthorized: false },
  });
  await client.connect();
  for (const name of ['Sent', 'Trash']) await client.mailboxCreate(name).catch(() => undefined);
  await client.logout();
}

const server = () => ({
  imapHost: inject('mailHost'),
  imapPort: inject('imapsPort'),
  smtpHost: inject('mailHost'),
  smtpPort: inject('smtpsPort'),
  smtpSecurity: 'tls',
  domains: ['mignas.test'],
});

function send(agent: Agent, message: Record<string, unknown>, files: [string, string][] = []) {
  const req = agent.post('/api/v1/email/send').field('message', JSON.stringify(message));
  for (const [name, body] of files) req.attach('files', Buffer.from(body), name);
  return req;
}

/** A real PNG of the given size (one colour), the way an image editor saves a small logo. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x2a)]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function waitFor<T>(fn: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 40; i++) {
    const v = await fn();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('timed out');
}

beforeAll(async () => {
  applyTestEnv({ MAIL_ALLOW_PRIVATE_HOSTS: 'true', MAIL_TLS_REJECT_UNAUTHORIZED: 'false' });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  admin = (await staff('mail.admin@demo.test', 'admin')).agent;
  amira = (await staff('mail.amira@demo.test', 'staff')).agent;
  const o = await staff('mail.omar@demo.test', 'staff');
  omar = o.agent;
  omarId = o.id;
  await makeFolders(MAIL_USERS.amira);
  await makeFolders(MAIL_USERS.omar);
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
});

describe('company email', () => {
  it('is not configured until an administrator sets the mail server', async () => {
    const r = await amira.get('/api/v1/email/mailbox').expect(200);
    expect(r.body as MyMailboxView).toMatchObject({ serverConfigured: false, mailbox: null });
    await amira
      .put('/api/v1/email/mailbox')
      .send({ address: MAIL_USERS.amira.address, password: MAIL_USERS.amira.password })
      .expect(503);
    await amira.get('/api/v1/email/messages').expect(503);
  });

  it('lets only administrators set the mail server', async () => {
    await amira.put('/api/v1/email/server').send(server()).expect(403);
    await amira.get('/api/v1/email/server').expect(403);
    await admin
      .put('/api/v1/email/server')
      .send({ ...server(), imapHost: 'not a host' })
      .expect(400);
    const r = await admin.put('/api/v1/email/server').send(server()).expect(200);
    expect((r.body as MailServerView).server).toMatchObject({ domains: ['mignas.test'] });
  });

  it('checks the address and password before connecting, and encrypts the password', async () => {
    const wrongDomain = await amira
      .put('/api/v1/email/mailbox')
      .send({ address: 'amira@gmail.com', password: 'x' })
      .expect(400);
    expect(JSON.stringify(wrongDomain.body)).toContain('@mignas.test');
    const wrongPass = await amira
      .put('/api/v1/email/mailbox')
      .send({ address: MAIL_USERS.amira.address, password: 'wrong password' })
      .expect(400);
    expect((wrongPass.body as { errors: { path: string }[] }).errors[0]?.path).toBe('password');

    const ok = await amira
      .put('/api/v1/email/mailbox')
      .send({
        address: MAIL_USERS.amira.address,
        password: MAIL_USERS.amira.password,
        displayName: 'Amira Saleh',
        signature: 'Amira Saleh\nSenior Consultant',
      })
      .expect(200);
    expect((ok.body as MyMailboxView).mailbox).toMatchObject({
      address: MAIL_USERS.amira.address,
      status: 'connected',
      signature: 'Amira Saleh\nSenior Consultant',
    });
    expect(JSON.stringify(ok.body)).not.toContain(MAIL_USERS.amira.password);
    const row = await db.mailAccount.findFirstOrThrow({
      where: { address: MAIL_USERS.amira.address },
    });
    expect(Buffer.from(row.passwordEnc).toString('latin1')).not.toContain(
      MAIL_USERS.amira.password,
    );

    // A new signature alone keeps the saved password.
    await amira
      .put('/api/v1/email/mailbox')
      .send({ address: MAIL_USERS.amira.address, displayName: 'Amira Saleh', signature: 'Amira' })
      .expect(200);
    // Nobody else can take the same mailbox.
    await omar
      .put('/api/v1/email/mailbox')
      .send({ address: MAIL_USERS.amira.address, password: MAIL_USERS.amira.password })
      .expect(400);
    await omar
      .put('/api/v1/email/mailbox')
      .send({ address: MAIL_USERS.omar.address, password: MAIL_USERS.omar.password })
      .expect(200);
  });

  let uid = 0;

  it('sends with attachments, keeps a copy in Sent and delivers to the inbox', async () => {
    await send(omar, { to: [], subject: 'x' }).expect(400);
    const r = await send(
      omar,
      {
        to: [MAIL_USERS.amira.address],
        subject: 'Investor shortlist',
        body: 'Hello Amira,\n<b>see</b> the list.',
      },
      [['shortlist.csv', 'name,budget\nAcme,1000000\n']],
    ).expect(201);
    expect((r.body as MailSendResult).savedToSent).toBe(true);

    const sent = (await omar.get('/api/v1/email/messages?folder=sent').expect(200))
      .body as MailList;
    expect(sent.rows[0]).toMatchObject({ subject: 'Investor shortlist', seen: true });

    const inbox = await waitFor(async () => {
      const l = (await amira.get('/api/v1/email/messages').expect(200)).body as MailList;
      return l.rows.find((m) => m.subject === 'Investor shortlist');
    });
    expect(inbox).toMatchObject({
      seen: false,
      hasAttachments: true,
      from: { address: MAIL_USERS.omar.address },
    });
    uid = inbox.uid;
    const unread = await amira.get('/api/v1/email/unread').expect(200);
    expect((unread.body as { unread: number }).unread).toBeGreaterThanOrEqual(1);
  });

  it('opens a message, marks it read and serves its attachment', async () => {
    const r = await amira.get(`/api/v1/email/messages/inbox/${String(uid)}`).expect(200);
    const m = r.body as MailMessageView;
    expect(m.text).toContain('<b>see</b> the list.');
    // The HTML part is the text escaped, never markup from what was typed.
    expect(m.html).toContain('&lt;b&gt;see&lt;/b&gt;');
    expect(m.attachments).toEqual([
      expect.objectContaining({ index: 0, fileName: 'shortlist.csv' }),
    ]);
    const file = await amira
      .get(`/api/v1/email/messages/inbox/${String(uid)}/attachments/0`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          cb(null, Buffer.concat(chunks));
        });
      })
      .expect(200);
    expect((file.body as Buffer).toString()).toContain('Acme,1000000');
    expect(file.headers['content-disposition']).toContain('shortlist.csv');

    const list = (await amira.get('/api/v1/email/messages').expect(200)).body as MailList;
    expect(list.rows.find((x) => x.uid === uid)?.seen).toBe(true);
    await amira
      .patch(`/api/v1/email/messages/inbox/${String(uid)}`)
      .send({ seen: false, flagged: true })
      .expect(204);
    const unread = (await amira.get('/api/v1/email/messages?unread=true').expect(200))
      .body as MailList;
    expect(unread.rows.find((x) => x.uid === uid)).toMatchObject({ seen: false, flagged: true });
  });

  it('replies in the same thread and forwards with the attachments', async () => {
    await send(amira, {
      to: [MAIL_USERS.omar.address],
      subject: 'Re: Investor shortlist',
      body: 'Thanks Omar.\n\nAmira',
      replyTo: { folder: 'inbox', uid },
    }).expect(201);
    const reply = await waitFor(async () => {
      const l = (await omar.get('/api/v1/email/messages').expect(200)).body as MailList;
      return l.rows.find((m) => m.subject === 'Re: Investor shortlist');
    });
    const sentByOmar = (await omar.get('/api/v1/email/messages?folder=sent').expect(200))
      .body as MailList;
    const original = (
      await omar
        .get(`/api/v1/email/messages/sent/${String(sentByOmar.rows[0]?.uid ?? 0)}`)
        .expect(200)
    ).body as MailMessageView;
    const r = await omar.get(`/api/v1/email/messages/inbox/${String(reply.uid)}`).expect(200);
    expect((r.body as MailMessageView).text).toContain('Thanks Omar.');
    expect(original.messageId).toBeTruthy();
    const amiraList = (await amira.get('/api/v1/email/messages').expect(200)).body as MailList;
    expect(amiraList.rows.find((x) => x.uid === uid)?.answered).toBe(true);

    await send(amira, {
      to: [MAIL_USERS.omar.address],
      subject: 'Fwd: Investor shortlist',
      body: 'For you.',
      forwardOf: { folder: 'inbox', uid },
    }).expect(201);
    const fwd = await waitFor(async () => {
      const l = (await omar.get('/api/v1/email/messages').expect(200)).body as MailList;
      return l.rows.find((m) => m.subject === 'Fwd: Investor shortlist');
    });
    expect(fwd.hasAttachments).toBe(true);
  });

  it('searches, counts folders and moves deleted mail to Trash', async () => {
    const found = (await amira.get('/api/v1/email/messages?q=shortlist').expect(200))
      .body as MailList;
    expect(found.rows.map((m) => m.uid)).toContain(uid);
    const none = (await amira.get('/api/v1/email/messages?q=zzzz-nothing').expect(200))
      .body as MailList;
    expect(none.rows).toEqual([]);

    const folders = (await amira.get('/api/v1/email/folders').expect(200)).body as MailFolderView[];
    expect(folders.map((f) => f.folder)).toEqual(['inbox', 'sent', 'trash']);

    const del = await amira.delete(`/api/v1/email/messages/inbox/${String(uid)}`).expect(200);
    expect(del.body).toEqual({ deleted: 'trash' });
    const trash = (await amira.get('/api/v1/email/messages?folder=trash').expect(200))
      .body as MailList;
    expect(trash.rows.some((m) => m.subject === 'Investor shortlist')).toBe(true);
    await amira.get(`/api/v1/email/messages/inbox/${String(uid)}`).expect(404);
  });

  it('puts the signature picture under the signature in sent mail, inside the message', async () => {
    // Nothing that is not really a PNG or JPEG, whatever it is called.
    await amira
      .post('/api/v1/email/mailbox/signature-image')
      .attach('file', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), {
        filename: 'logo.png',
        contentType: 'image/png',
      })
      .expect(400);
    await amira
      .post('/api/v1/email/mailbox/signature-image')
      .attach('file', Buffer.alloc(300 * 1024 + 1, 1), 'big.png')
      .expect(400);
    await amira
      .post('/api/v1/email/mailbox/signature-image')
      .attach('file', png(4000, 10), 'wide.png')
      .expect(400);

    await amira
      .put('/api/v1/email/mailbox')
      .send({ address: MAIL_USERS.amira.address, signature: 'Amira\nSenior consultant' })
      .expect(200);
    const logo = png(480, 120);
    const set = await amira
      .post('/api/v1/email/mailbox/signature-image')
      .attach('file', logo, 'logo.png')
      .expect(201);
    expect((set.body as MyMailboxView).mailbox?.signatureImage).toMatchObject({
      contentType: 'image/png',
      width: 480,
      height: 120,
      showWidth: 240,
      showHeight: 60,
      size: logo.length,
    });
    const file = await amira
      .get('/api/v1/email/mailbox/signature-image')
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          cb(null, Buffer.concat(chunks));
        });
      })
      .expect(200);
    expect((file.body as Buffer).equals(logo)).toBe(true);
    expect(file.headers['content-type']).toBe('image/png');
    // Everyone has only their own picture.
    await omar.get('/api/v1/email/mailbox/signature-image').expect(404);
    // The mailbox view never carries the picture's bytes.
    const view = (await amira.get('/api/v1/email/mailbox').expect(200)).body as MyMailboxView;
    expect(JSON.stringify(view).length).toBeLessThan(2000);

    await send(amira, {
      to: [MAIL_USERS.omar.address],
      subject: 'With my logo',
      body: 'Dear Omar,\nplease see below.\n\n-- \nAmira\nSenior consultant\n\nOn Monday you wrote:\n> hi',
      signatureImage: true,
    }).expect(201);
    const got = await waitFor(async () => {
      const l = (await omar.get('/api/v1/email/messages').expect(200)).body as MailList;
      return l.rows.find((m) => m.subject === 'With my logo');
    });
    expect(got.hasAttachments).toBe(false);
    const m = (await omar.get(`/api/v1/email/messages/inbox/${String(got.uid)}`).expect(200))
      .body as MailMessageView;
    // The picture travels in the message and shows under the signature, above the quote.
    const html = m.html ?? '';
    const pic = html.indexOf('data:image/png;base64,');
    expect(pic).toBeGreaterThan(html.indexOf('Senior consultant'));
    expect(pic).toBeLessThan(html.indexOf('you wrote'));
    expect(html).toContain('width="240"');
    expect(m.text).not.toContain('data:');

    const removed = await amira.delete('/api/v1/email/mailbox/signature-image').expect(200);
    expect((removed.body as MyMailboxView).mailbox?.signatureImage).toBeNull();
    await amira.get('/api/v1/email/mailbox/signature-image').expect(404);
  });

  it('shows administrators who connected, never the mail, and lets them remove a mailbox', async () => {
    const view = (await admin.get('/api/v1/email/server').expect(200)).body as MailServerView;
    expect(view.mailboxes.map((m) => m.address).sort()).toEqual([
      MAIL_USERS.amira.address,
      MAIL_USERS.omar.address,
    ]);
    expect(JSON.stringify(view)).not.toContain('pass');
    // An administrator's own mail routes are their own mailbox, which they have not connected.
    await admin.get('/api/v1/email/messages').expect(503);

    await admin.delete(`/api/v1/email/mailboxes/${omarId}`).expect(204);
    const mine = (await omar.get('/api/v1/email/mailbox').expect(200)).body as MyMailboxView;
    expect(mine.mailbox).toBeNull();
  });

  it('keeps an audit trail without passwords or message text', async () => {
    const rows = await db.auditLog.findMany({
      where: {
        action: {
          in: [
            'mail_server.saved',
            'mail_account.connected',
            'mail.sent',
            'mail_account.disconnected',
            'mail_account.signature_image_added',
            'mail_account.signature_image_removed',
          ],
        },
      },
    });
    const actions = new Set(rows.map((r) => r.action));
    expect(actions).toEqual(
      new Set([
        'mail_server.saved',
        'mail_account.connected',
        'mail.sent',
        'mail_account.disconnected',
        'mail_account.signature_image_added',
        'mail_account.signature_image_removed',
      ]),
    );
    const text = JSON.stringify(rows.map((r) => [r.metadata, r.diff]));
    expect(text).not.toContain(MAIL_USERS.amira.password);
    expect(text).not.toContain('Thanks Omar');
  });
});
