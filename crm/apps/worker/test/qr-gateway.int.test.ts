import { randomBytes, randomUUID } from 'node:crypto';
import { createPrismaClient, parseKeyring, type PrismaClient } from '@flydesk/db';
import type { ObjectStore, QrIncoming, QrPast } from '@flydesk/inbox';
import { WHATSAPP_QR_SETTINGS_KEY } from '@flydesk/shared';
import type { AnyMessageContent } from 'baileys';
import { proto } from 'baileys';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createLog } from '../src/log.js';
import { QrAuthStore } from '../src/qr/auth-store.js';
import { QrGateway } from '../src/qr/gateway.js';
import { Lease } from '../src/qr/lease.js';
import type { LinkedSocket, SocketEvents } from '../src/qr/socket.js';

/** The QR gateway (ADR 0073) against real Postgres, with a stand-in for the phone. */
const keyring = parseKeyring(`1:${randomBytes(32).toString('base64')}`, 1);
/** Each older-chats test has its own customer, so that none meets another's contact. */
let CUSTOMER = '971551110073';
const PHONE = '971500000073';

let prisma: PrismaClient;
let orgId = '';
let branchId = '';
let saraId = '';
let account = '';
let gateway: QrGateway;
const phones: FakePhone[] = [];

class FakePhone implements LinkedSocket {
  sent: { to: unknown; content: AnyMessageContent; id: string; quoted: unknown }[] = [];
  loggedOut = false;
  isClosed = false;
  onWhatsApp = true;
  sendError: Error | null = null;
  constructor(
    readonly store: QrAuthStore,
    readonly events: SocketEvents,
    readonly opts: { history: boolean },
  ) {}
  newMessageId = () => `3EB0${randomBytes(8).toString('hex').toUpperCase()}`;
  exists = () => Promise.resolve(this.onWhatsApp);
  send: LinkedSocket['send'] = (to, content, { id, quoted }) => {
    if (this.sendError) return Promise.reject(this.sendError);
    this.sent.push({ to, content, id, quoted });
    return Promise.resolve();
  };
  download = (web: string) => Promise.resolve(new TextEncoder().encode(`file:${web}`));
  logout = () => {
    this.loggedOut = true;
    this.events.close('logged_out', null);
    return Promise.resolve();
  };
  close = () => {
    this.isClosed = true;
  };
}
const phone = (): FakePhone => {
  const p = phones.at(-1);
  if (!p) throw new Error('no phone');
  return p;
};

const stored = new Map<string, Uint8Array>();
const store = {
  put: (key: string, body: Uint8Array) => {
    stored.set(key, body);
    return Promise.resolve();
  },
  bytes: (key: string) => Promise.resolve(stored.get(key) ?? new Uint8Array()),
} as unknown as ObjectStore;

const newGateway = () =>
  new QrGateway({
    prisma,
    keyring,
    connect: (s, events, opts) => {
      const p = new FakePhone(s, events, opts);
      phones.push(p);
      return Promise.resolve(p);
    },
    media: { store, clamav: null },
    live: () => undefined,
    log: createLog('error'),
    random: () => 0.5,
  });

const session = (id = account) =>
  prisma.whatsAppQrSession.findUniqueOrThrow({ where: { channelAccountId: id } });
const settle = async (id = account) => {
  await gateway.connections.get(id)?.inbox;
  await gateway.connections.get(id)?.inbox;
};
/** Runs rounds until the queue has moved. */
const round = async () => {
  await gateway.tick();
  await expect.poll(() => [...gateway.connections.values()].some((c) => c.sending)).toBe(false);
};
const setEnabled = (enabled: boolean) =>
  prisma.appSetting.upsert({
    where: { organizationId_key: { organizationId: orgId, key: WHATSAPP_QR_SETTINGS_KEY } },
    create: { organizationId: orgId, key: WHATSAPP_QR_SETTINGS_KEY, value: { enabled } },
    update: { value: { enabled } },
  });

async function number(ownerUserId: string): Promise<string> {
  const a = await prisma.channelAccount.create({
    data: {
      organizationId: orgId,
      branchId,
      kind: 'wa_number',
      name: 'Sara',
      onBusinessApp: true,
      linkMethod: 'qr',
      ownerUserId,
    },
  });
  await prisma.whatsAppQrSession.create({
    data: { channelAccountId: a.id, organizationId: orgId, wanted: 'link', revision: 1 },
  });
  return a.id;
}

async function connect(waId = PHONE) {
  await gateway.tick();
  const p = phone();
  p.store.creds.me = { id: `${waId}:1@s.whatsapp.net` };
  await p.store.saveCreds();
  p.events.open({ waId });
  await settle();
  return p;
}

const incoming = (id: string, body: string, over: Partial<QrIncoming> = {}): QrIncoming => ({
  message: {
    id,
    timestamp: String(Math.floor(Date.now() / 1000)),
    type: 'text',
    text: { body },
  },
  peer: { waId: CUSTOMER, lid: undefined, name: 'Mona' },
  fromMe: false,
  ...over,
});

async function chat() {
  const identity = await prisma.contactIdentity.findFirstOrThrow({
    where: { organizationId: orgId, waId: CUSTOMER },
  });
  return prisma.conversation.findFirstOrThrow({
    where: { contactId: identity.contactId, channelAccountId: account },
  });
}

async function queue(body: string, paced: boolean): Promise<string> {
  const c = await chat();
  const id = randomUUID();
  const createdAt = new Date();
  await prisma.message.create({
    data: {
      id,
      createdAt,
      organizationId: orgId,
      conversationId: c.id,
      direction: 'outbound',
      type: 'text',
      status: 'queued',
      content: { kind: 'text', body },
      sentByUserId: saraId,
    },
  });
  await prisma.whatsAppQrSend.create({
    data: {
      id,
      messageCreatedAt: createdAt,
      organizationId: orgId,
      channelAccountId: account,
      conversationId: c.id,
      contactId: c.contactId,
      sentByUserId: saraId,
      paced,
      fingerprint: body,
    },
  });
  return id;
}
const message = (id: string) => prisma.message.findFirstOrThrow({ where: { id } });
const send = (id: string) => prisma.whatsAppQrSend.findUniqueOrThrow({ where: { id } });

beforeAll(async () => {
  prisma = createPrismaClient({ connectionString: inject('databaseUrl'), max: 5 });
  orgId = (await prisma.organization.findFirstOrThrow()).id;
  branchId = (await prisma.branch.findFirstOrThrow()).id;
  saraId = (
    await prisma.user.create({
      data: {
        organizationId: orgId,
        branchId,
        email: 'sara@qr.test',
        displayName: 'Sara QR',
        status: 'active',
      },
    })
  ).id;
});

beforeEach(async () => {
  phones.length = 0;
  await setEnabled(true);
  account = await number(saraId);
  gateway = newGateway();
});

afterEach(async () => {
  await gateway.stop();
  await prisma.whatsAppQrSession.updateMany({ data: { wanted: 'off' } });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('linking', () => {
  it('shows an encrypted code, connects, survives a restart and unlinks', async () => {
    await gateway.tick();
    phone().events.qr('2@secret-code');
    await settle();
    const waiting = await session();
    expect(waiting.status).toBe('qr');
    expect(Buffer.from(waiting.qrEnc ?? []).toString('latin1')).not.toContain('secret-code');

    await connect();
    const on = await session();
    expect(on).toMatchObject({ status: 'connected', wanted: 'on', waId: PHONE, qrEnc: null });
    expect(Buffer.from(on.credsEnc ?? []).toString('latin1')).not.toContain(PHONE);
    const number = await prisma.channelAccount.findUniqueOrThrow({ where: { id: account } });
    expect(number.displayPhone).toBe(`+${PHONE}`);

    // A deploy: a new gateway takes the phone up again without a scan.
    await gateway.stop();
    gateway = newGateway();
    await gateway.tick();
    expect(phone().store.creds.me?.id).toContain(PHONE);
    phone().events.open({ waId: PHONE });
    await settle();

    await prisma.whatsAppQrSession.update({
      where: { channelAccountId: account },
      data: { wanted: 'unlink', revision: { increment: 1 } },
    });
    await gateway.tick();
    expect(phone().loggedOut).toBe(true);
    expect(await session()).toMatchObject({
      status: 'unlinked',
      wanted: 'off',
      credsEnc: null,
      problem: null,
      waId: PHONE,
    });
    expect(await prisma.whatsAppQrKey.count({ where: { channelAccountId: account } })).toBe(0);
    const audit = await prisma.auditLog.findMany({ where: { entityId: account } });
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'integration.whatsapp_qr_connected',
        'integration.whatsapp_qr_unlinked',
      ]),
    );
  });

  it('refuses a phone that is already linked, and another phone for the same number', async () => {
    await connect();
    const first = account;
    account = await number(saraId);
    const p = await connect();
    expect(p.loggedOut).toBe(true);
    expect(await session()).toMatchObject({ status: 'already_linked', credsEnc: null });

    account = first;
    await prisma.whatsAppQrSession.update({
      where: { channelAccountId: first },
      data: { wanted: 'link', revision: { increment: 1 } },
    });
    await gateway.tick();
    phone().events.open({ waId: '971509999999' });
    await settle();
    expect(await session()).toMatchObject({ status: 'wrong_phone', waId: PHONE });
  });

  it('stops when the code runs out, the phone removes it, WhatsApp blocks it or it is switched off', async () => {
    await gateway.tick();
    phone().events.qr('2@code');
    phone().events.close('qr_ended', null);
    await settle();
    expect(await session()).toMatchObject({ status: 'expired', wanted: 'off', problem: null });

    // No code ever came: WhatsApp could not be reached, which is not the consultant's doing.
    account = await number(saraId);
    for (let i = 0; i < 3; i++) {
      const c = gateway.connections.get(account);
      if (c) c.retryAt = 0;
      await gateway.tick();
      phone().events.close('qr_ended', 'getaddrinfo ENOTFOUND');
      await settle();
    }
    expect(await session()).toMatchObject({ status: 'expired', problem: 'unreachable' });

    account = await number(saraId);
    const p = await connect();
    await setEnabled(false);
    await gateway.tick();
    expect(p.isClosed).toBe(true);
    expect((await session()).credsEnc).not.toBeNull();
    await setEnabled(true);
    await gateway.tick();
    phone().events.open({ waId: PHONE });
    await settle();
    phone().events.close('restricted', 'account blocked');
    await settle();
    expect(await session()).toMatchObject({ status: 'restricted', problem: 'account blocked' });
    const before = phones.length;
    await gateway.tick();
    expect(phones.length).toBe(before);
  });

  it('unlinks the phone of someone who left', async () => {
    const leaver = await prisma.user.create({
      data: {
        organizationId: orgId,
        branchId,
        email: 'leaver@qr.test',
        displayName: 'Leaver',
        status: 'active',
      },
    });
    account = await number(leaver.id);
    const p = await connect('971500000074');
    await prisma.user.update({ where: { id: leaver.id }, data: { status: 'suspended' } });
    await gateway.tick();
    expect(p.loggedOut).toBe(true);
    expect((await session()).status).toBe('unlinked');
  });
});

describe('older chats', () => {
  const DAY = 86_400_000;
  const usual = CUSTOMER;
  let next = 971551120000;
  beforeEach(() => {
    CUSTOMER = String(next++);
  });
  afterAll(() => {
    CUSTOMER = usual;
  });
  const past = (id: string, body: string, daysAgo: number, over: Partial<QrPast> = {}): QrPast => ({
    ...incoming(id, body),
    status: null,
    ...over,
    message: {
      ...(over.message ?? incoming(id, body).message),
      id,
      timestamp: String(Math.floor((Date.now() - daysAgo * DAY) / 1000)),
    },
  });
  const copied = () => gateway.copies.get(account)?.done;

  it('are filed in their own time, read, with names, once', async () => {
    const p = await connect();
    expect(p.opts.history).toBe(true);
    const chunk = [
      past('H3', 'And the rent?', 2),
      past('H2', 'Yes', 3, { fromMe: true, status: 'read' }),
      past('H1', 'Is it free?', 4),
    ];
    p.events.history(chunk, []);
    p.events.history(chunk, []);
    p.events.message(incoming('N1', 'Hello again'));
    await settle();
    await copied();
    const c = await chat();
    expect(c).toMatchObject({
      assigneeId: saraId,
      unreadCount: 1,
      lastMessagePreview: 'Hello again',
    });
    const all = await prisma.message.findMany({
      where: { conversationId: c.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(all.map((m) => [m.externalId, m.direction, m.status, m.origin])).toEqual([
      ['H1', 'inbound', 'received', 'history'],
      ['H2', 'outbound', 'read', 'history'],
      ['H3', 'inbound', 'received', 'history'],
      ['N1', 'inbound', 'received', 'business_app'],
    ]);
    expect(all[1]?.sentByUserId).toBe(saraId);
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: c.contactId } });
    expect(contact.displayName).toBe('Mona');
  });

  it('fetch recent files only, and a later list of names fills in bare numbers', async () => {
    const p = await connect();
    const photo = (id: string) => ({
      id,
      timestamp: '0',
      type: 'image',
      image: { id: '' },
      wa_web: id,
    });
    const peer = { waId: CUSTOMER, lid: undefined, name: undefined };
    p.events.history(
      [
        past('OLD', '', 60, { message: photo('OLD'), peer }),
        past('NEW', '', 1, { message: photo('NEW'), peer }),
      ],
      [],
    );
    p.events.history([], [{ waId: CUSTOMER, name: 'Mona Saved' }]);
    await settle();
    await copied();
    const c = await chat();
    const files = await prisma.attachment.findMany({
      where: { conversationId: c.id },
      orderBy: { messageCreatedAt: 'asc' },
    });
    expect(files.map((f) => f.status)).toEqual(['failed', 'pending']);
    const identity = await prisma.contactIdentity.findFirstOrThrow({
      where: { organizationId: orgId, waId: CUSTOMER },
      include: { contact: true },
    });
    expect(identity.contact.displayName).toBe('Mona Saved');
  });

  it('keep an old STOP unless the customer came back', async () => {
    const p = await connect();
    const optedOut = async () =>
      prisma.whatsAppOptOut.count({ where: { contactId: (await chat()).contactId } });
    p.events.history([past('S1', 'STOP', 9)], []);
    await settle();
    await copied();
    expect(await optedOut()).toBe(1);
    p.events.history([past('S2', 'START', 5)], []);
    await copied();
    expect(await optedOut()).toBe(0);
    p.events.history([past('S0', 'stop', 30)], []);
    await copied();
    expect(await optedOut()).toBe(0);
  });

  it('go on through a reconnect, and never come from the wrong phone', async () => {
    let p = await connect();
    p.events.history([past('R1', 'Before', 2)], []);
    await prisma.whatsAppQrSession.update({
      where: { channelAccountId: account },
      data: { revision: { increment: 1 } },
    });
    await gateway.tick();
    await copied();
    expect((await chat()).lastMessagePreview).toBe('Before');

    await prisma.whatsAppQrSession.update({
      where: { channelAccountId: account },
      data: { wanted: 'link', revision: { increment: 1 } },
    });
    await gateway.tick();
    p = phone();
    const copy = new Promise<void>((resolve) => {
      p.events.open({ waId: '971509999999' });
      p.events.history([past('W1', 'Not ours', 1)], []);
      resolve(copied());
    });
    await settle();
    await copy;
    expect(
      await prisma.messageRef.count({ where: { channelAccountId: account, externalId: 'W1' } }),
    ).toBe(0);
  });

  it('are not asked for when the administrator switched that off', async () => {
    await prisma.appSetting.update({
      where: { organizationId_key: { organizationId: orgId, key: WHATSAPP_QR_SETTINGS_KEY } },
      data: { value: { enabled: true, copyHistory: false } },
    });
    await gateway.tick();
    expect(phone().opts.history).toBe(false);
  });
});

describe('the key store', () => {
  it('keeps every kind of key encrypted and gives it back as it was', async () => {
    const keys = new QrAuthStore(prisma, keyring, account);
    const store = keys.state.keys;
    const pair = { private: randomBytes(32), public: randomBytes(32) };
    await store.set({
      'pre-key': { '1': pair, '2': pair },
      session: { '97150.0': randomBytes(40) },
      'app-state-sync-key': {
        'a/b=': proto.Message.AppStateSyncKeyData.create({ keyData: randomBytes(32) }),
      },
      'lid-mapping': { '97150': '123' },
    });
    await store.set({ 'pre-key': { '2': null } });
    const back = await store.get('pre-key', ['1', '2']);
    expect(Object.keys(back)).toEqual(['1']);
    expect(Buffer.from(back['1']?.private ?? []).equals(pair.private)).toBe(true);
    const sync = await store.get('app-state-sync-key', ['a/b=']);
    expect(sync['a/b=']?.keyData).toHaveLength(32);
    expect(await store.get('lid-mapping', ['97150'])).toEqual({ '97150': '123' });

    // A row copied to another number does not decrypt.
    const other = await number(saraId);
    const row = await prisma.whatsAppQrKey.findFirstOrThrow({
      where: { channelAccountId: account, type: 'pre-key' },
    });
    await prisma.whatsAppQrKey.create({ data: { ...row, channelAccountId: other } });
    await expect(
      new QrAuthStore(prisma, keyring, other).state.keys.get('pre-key', ['1']),
    ).rejects.toThrow();
  });
});

describe('chats', () => {
  it('files received and phone-sent messages once, for the owner, on the lead', async () => {
    const contact = await prisma.contact.create({
      data: {
        organizationId: orgId,
        branchId,
        displayName: 'Mona Lead',
        identities: {
          create: {
            organizationId: orgId,
            channel: 'whatsapp',
            waId: CUSTOMER,
            phoneE164: `+${CUSTOMER}`,
          },
        },
      },
    });
    const lead = await prisma.leadIntake.create({
      data: {
        organizationId: orgId,
        source: 'import',
        sourceRef: randomUUID(),
        contactId: contact.id,
        status: 'assigned',
      },
    });
    const p = await connect();
    p.events.message(incoming('IN1', 'Hello'));
    p.events.message(incoming('IN1', 'Hello'));
    p.events.message(incoming('OUT1', 'From my phone', { fromMe: true }));
    const old = incoming('OLD', 'Last year');
    old.message.timestamp = '1700000000';
    p.events.message(old);
    await settle();
    const c = await chat();
    expect(c).toMatchObject({ assigneeId: saraId, contactId: contact.id });
    const rows = await prisma.message.findMany({
      where: { conversationId: c.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((m) => [m.externalId, m.direction, m.status, m.sentByUserId])).toEqual([
      ['IN1', 'inbound', 'received', null],
      ['OUT1', 'outbound', 'sent', saraId],
    ]);
    expect(
      (await prisma.leadIntake.findUniqueOrThrow({ where: { id: lead.id } })).conversationId,
    ).toBe(c.id);
  });

  it('keeps one contact when a hidden phone number becomes known', async () => {
    const p = await connect();
    const lid = '555000111';
    const waId = '971559990073';
    p.events.message(incoming('L1', 'Hi', { peer: { waId: undefined, lid, name: 'Hidden' } }));
    p.events.message(incoming('L2', 'Again', { peer: { waId, lid, name: 'Hidden' } }));
    await settle();
    const refs = await prisma.messageRef.findMany({ where: { channelAccountId: account } });
    expect(refs).toHaveLength(2);
    expect(refs[0]?.conversationId).toBe(refs[1]?.conversationId);
  });

  it('saves a received file through the phone', async () => {
    const p = await connect();
    const item = incoming('F1', '');
    item.message = {
      id: 'F1',
      timestamp: item.message.timestamp,
      type: 'image',
      image: { id: '', mime_type: 'image/jpeg' },
      wa_web: 'd2Vi',
    };
    p.events.message(item);
    await settle();
    await gateway.tick();
    const ref = await prisma.messageRef.findFirstOrThrow({ where: { channelAccountId: account } });
    const att = await prisma.attachment.findFirstOrThrow({ where: { messageId: ref.messageId } });
    expect(att).toMatchObject({ status: 'stored', mimeType: 'image/jpeg', externalMediaId: null });
    expect(new TextDecoder().decode(stored.get(att.storageKey ?? ''))).toBe('file:d2Vi');
  });
});

describe('sending', () => {
  it('sends replies at once, spaces cold messages out and follows the ticks', async () => {
    const p = await connect();
    p.events.message(incoming('S1', 'Hello'));
    await settle();
    const cold1 = await queue('Offer A', true);
    const cold2 = await queue('Offer B', true);
    const reply = await queue('Reply', false);
    for (let i = 0; i < 4; i++) await round();
    expect(p.sent.map((s) => (s.content as { text: string }).text)).toEqual(['Reply', 'Offer A']);
    expect((await message(cold2)).status).toBe('queued');
    const gap = ((await session()).nextPacedAt?.getTime() ?? 0) - Date.now();
    expect(gap).toBeGreaterThan(50_000);
    expect(gap).toBeLessThanOrEqual(60_000);
    expect(await message(reply)).toMatchObject({ status: 'sent', externalId: p.sent[0]?.id });

    p.events.tick(p.sent[0]?.id ?? '', 'read');
    p.events.tick(p.sent[1]?.id ?? '', 'failed');
    await settle();
    expect((await message(reply)).status).toBe('read');
    expect((await message(cold1)).status).toBe('failed');
    expect((await send(cold1)).status).toBe('failed');

    await prisma.whatsAppQrSession.update({
      where: { channelAccountId: account },
      data: { nextPacedAt: new Date() },
    });
    await round();
    expect(p.sent).toHaveLength(3);
    expect(
      await prisma.auditLog.count({
        where: {
          action: 'whatsapp_qr.message_sent',
          metadata: { path: ['messageId'], equals: cold2 },
        },
      }),
    ).toBe(1);
  });

  it('never sends after STOP, even what was already waiting, until START', async () => {
    const p = await connect();
    p.events.message(incoming('T1', 'Hello'));
    await settle();
    const waiting = await queue('Later', false);
    p.events.message(incoming('T2', 'STOP'));
    await settle();
    await round();
    expect(p.sent).toHaveLength(0);
    expect(await message(waiting)).toMatchObject({ status: 'failed' });
    p.events.message(incoming('T3', 'Start'));
    await settle();
    await queue('Welcome back', false);
    await round();
    expect(p.sent).toHaveLength(1);
  });

  it('does not write to numbers without WhatsApp, and never repeats a send that may have gone', async () => {
    const p = await connect();
    p.events.message(incoming('U1', 'Hello'));
    await settle();
    p.onWhatsApp = false;
    const nobody = await queue('Hi', true);
    await round();
    expect((await send(nobody)).error).toContain('not on WhatsApp');
    p.sendError = new Error('socket died');
    const lost = await queue('Once', false);
    await round();
    p.sendError = null;
    await round();
    expect(p.sent).toHaveLength(0);
    expect((await message(lost)).status).toBe('failed');
  });

  it('gives up messages that waited too long and those cut off by a crash', async () => {
    const p = await connect();
    p.events.message(incoming('V1', 'Hello'));
    await settle();
    const old = await queue('Stale', true);
    const cut = await queue('Cut off', false);
    await prisma.whatsAppQrSend.update({
      where: { id: old },
      data: { createdAt: new Date(Date.now() - 4 * 3_600_000) },
    });
    await prisma.whatsAppQrSend.update({
      where: { id: cut },
      data: { status: 'sending', attemptedAt: new Date(Date.now() - 3_600_000) },
    });
    await gateway.stop();
    gateway = newGateway();
    await gateway.tick();
    expect((await message(old)).status).toBe('failed');
    expect((await message(cut)).status).toBe('failed');
  });
});

describe('the lease', () => {
  it('lets one gateway at a time hold the phones', async () => {
    const redis = new Redis(inject('redisUrl'));
    const [a, b] = [new Lease(redis, 'test:lease'), new Lease(redis, 'test:lease')];
    expect(await a.hold()).toBe(true);
    expect(await b.hold()).toBe(false);
    expect(await a.hold()).toBe(true);
    await a.release();
    expect(await b.hold()).toBe(true);
    await redis.quit();
  });
});
