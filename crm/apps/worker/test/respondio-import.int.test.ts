import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPrismaClient, type PrismaClient } from '@flydesk/db';
import { importRespondIo, type ImportAccount } from '@flydesk/inbox';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

/** A Respond.io export on disk, loaded twice into a real database. */
let prisma: PrismaClient;
let account: ImportAccount;
let dir = '';
const stored = new Map<string, Uint8Array>();
const store = {
  put: (key: string, body: Uint8Array) => {
    stored.set(key, body);
    return Promise.resolve();
  },
};
const T = 1_700_000_000;
const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

function writeExport(extra: unknown[] = []) {
  writeFileSync(
    join(dir, 'contacts.jsonl'),
    jsonl([
      {
        id: 101,
        firstName: 'Sara',
        lastName: 'Khan',
        phone: '+971 50 111 2222',
        status: 'open',
        assignee: { id: 7, email: 'agent@rio.example' },
      },
      { id: 102, firstName: 'Old', phone: '+971 50 333 4444', status: 'close' },
      { id: 103, firstName: 'Email only', email: 'x@example.com' },
    ]),
  );
  writeFileSync(
    join(dir, 'messages', '101.jsonl'),
    jsonl([
      {
        messageId: 1,
        channelMessageId: 'wamid.rio1',
        channelId: 9,
        traffic: 'incoming',
        message: { type: 'text', text: 'Hi, my visa?' },
        status: [{ value: 'received', timestamp: T }],
      },
      {
        messageId: 2,
        channelId: 9,
        traffic: 'outgoing',
        sender: { source: 'user', userId: 7 },
        message: {
          type: 'attachment',
          attachment: {
            type: 'file',
            url: 'https://rio.example/f/2',
            mimeType: 'application/pdf',
            fileName: 'visa.pdf',
          },
        },
        status: [
          { value: 'sent', timestamp: T + 60 },
          { value: 'read', timestamp: T + 120 },
        ],
      },
      {
        messageId: 3,
        channelId: 9,
        traffic: 'outgoing',
        message: {
          type: 'attachment',
          attachment: { type: 'image', url: 'https://rio.example/3' },
        },
        status: [{ value: 'delivered', timestamp: T + 180 }],
      },
      {
        messageId: 4,
        channelId: 55,
        traffic: 'incoming',
        message: { type: 'text', text: 'from Instagram' },
        status: [{ value: 'received', timestamp: T + 200 }],
      },
      ...extra,
    ]),
  );
  writeFileSync(
    join(dir, 'messages', '103.jsonl'),
    jsonl([
      {
        messageId: 9,
        channelId: 9,
        traffic: 'incoming',
        message: { type: 'text', text: 'e' },
        status: [{ value: 'received', timestamp: T }],
      },
    ]),
  );
  writeFileSync(
    join(dir, 'media.jsonl'),
    jsonl([{ messageId: 2, url: 'https://rio.example/f/2', path: 'media/2-visa.pdf' }]),
  );
  writeFileSync(join(dir, 'media', '2-visa.pdf'), '%PDF-1.4 visa');
  writeFileSync(
    join(dir, 'users.json'),
    JSON.stringify({ items: [{ id: 7, email: 'agent@rio.example' }] }),
  );
}

const run = (dryRun = false) =>
  importRespondIo({
    dir,
    prisma,
    account,
    store,
    clamav: null,
    channelIds: new Set(['9']),
    fetchFiles: false,
    dryRun,
    log: () => undefined,
  });

beforeAll(async () => {
  prisma = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  const org = await prisma.organization.findFirstOrThrow();
  const branch = await prisma.branch.findFirstOrThrow();
  const row = await prisma.channelAccount.create({
    data: {
      organizationId: org.id,
      branchId: branch.id,
      kind: 'wa_number',
      name: 'Customer care',
      displayPhone: '+1 555-010-0123',
    },
  });
  account = { id: row.id, organizationId: org.id, branchId: branch.id, departmentId: null };
  await prisma.user.create({
    data: {
      organizationId: org.id,
      branchId: branch.id,
      email: 'agent@rio.example',
      displayName: 'Agent',
      status: 'active',
    },
  });
  dir = mkdtempSync(join(tmpdir(), 'rio-'));
  mkdirSync(join(dir, 'messages'));
  mkdirSync(join(dir, 'media'));
  writeExport();
});

afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await prisma.$disconnect();
});

describe('Respond.io import', () => {
  it('a dry run counts and changes nothing', async () => {
    const { totals } = await run(true);
    expect(totals).toMatchObject({ contactsRead: 3, contactsWithoutPhone: 1, messagesImported: 0 });
    expect(await prisma.conversation.count({ where: { channelAccountId: account.id } })).toBe(0);
  });

  it('loads contacts, chats, messages with their times, senders and files', async () => {
    const { totals, contacts } = await run();
    expect(totals).toMatchObject({
      contactsRead: 3,
      contactsCreated: 2,
      contactsWithoutPhone: 1,
      chatsCreated: 2,
      messagesImported: 3,
      messagesOtherChannel: 1,
      messagesOfSkippedContacts: 1,
      filesSaved: 1,
      filesMissing: 1,
      unreconciled: 0,
    });
    expect(contacts.find((c) => c.respondioId === '101')).toMatchObject({
      exported: 3,
      imported: 3,
      inFlyDesk: 3,
      files: 2,
      filesSaved: 1,
    });

    const ident = await prisma.contactIdentity.findFirstOrThrow({
      where: { waId: '971501112222' },
      include: { contact: true },
    });
    expect(ident.contact.displayName).toBe('Sara Khan');
    const chat = await prisma.conversation.findFirstOrThrow({
      where: { contactId: ident.contactId },
      include: { assignee: true },
    });
    expect(chat).toMatchObject({
      status: 'open',
      lastMessageAt: new Date((T + 180) * 1000),
      lastMessageDir: 'outbound',
      lastMessageKind: 'image',
      lastInboundAt: new Date(T * 1000),
      unreadCount: 0,
    });
    expect(chat.assignee?.email).toBe('agent@rio.example');
    const old = await prisma.contactIdentity.findFirstOrThrow({ where: { waId: '971503334444' } });
    expect(
      await prisma.conversation.findFirstOrThrow({ where: { contactId: old.contactId } }),
    ).toMatchObject({ status: 'resolved', lastMessageAt: null });

    const msgs = await prisma.message.findMany({
      where: { conversationId: chat.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(msgs.map((m) => [m.direction, m.status, m.createdAt.getTime()])).toEqual([
      ['inbound', 'received', T * 1000],
      ['outbound', 'read', (T + 60) * 1000],
      ['outbound', 'delivered', (T + 180) * 1000],
    ]);
    expect(msgs[0]?.externalId).toBe('wamid.rio1');
    expect(msgs[1]?.sentByUserId).toBe(chat.assigneeId);
    const files = await prisma.attachment.findMany({
      where: { conversationId: chat.id },
      orderBy: { messageCreatedAt: 'asc' },
    });
    expect(files.map((f) => [f.kind, f.status, f.fileName])).toEqual([
      ['document', 'stored', 'visa.pdf'],
      ['image', 'failed', null],
    ]);
    expect(new TextDecoder().decode(stored.get(files[0]?.storageKey ?? ''))).toBe('%PDF-1.4 visa');
  });

  it('a second run adds only what is new, never duplicates', async () => {
    writeExport([
      {
        messageId: 5,
        channelId: 9,
        traffic: 'incoming',
        message: { type: 'text', text: 'Thank you' },
        status: [{ value: 'received', timestamp: T + 900 }],
      },
    ]);
    const { totals } = await run();
    expect(totals).toMatchObject({
      contactsCreated: 0,
      contactsMatched: 2,
      chatsCreated: 0,
      messagesImported: 1,
      messagesAlreadyThere: 3,
      unreconciled: 0,
    });
    const chat = await prisma.conversation.findFirstOrThrow({
      where: { channelAccountId: account.id, status: 'open' },
    });
    expect(await prisma.message.count({ where: { conversationId: chat.id } })).toBe(4);
    expect(chat).toMatchObject({ lastMessagePreview: 'Thank you', lastMessageDir: 'inbound' });
  });

  it('skips a message FlyDesk already received live from WhatsApp', async () => {
    const chat = await prisma.conversation.findFirstOrThrow({
      where: { channelAccountId: account.id, status: 'open' },
    });
    const at = new Date((T + 1000) * 1000);
    const live = await prisma.message.create({
      data: {
        createdAt: at,
        organizationId: account.organizationId,
        conversationId: chat.id,
        direction: 'inbound',
        type: 'text',
        externalId: 'wamid.live',
        status: 'received',
        content: { kind: 'text', body: 'live' },
      },
    });
    await prisma.messageRef.create({
      data: {
        channelAccountId: account.id,
        externalId: 'wamid.live',
        messageId: live.id,
        messageCreatedAt: at,
        conversationId: chat.id,
      },
    });
    writeExport([
      {
        messageId: 6,
        channelMessageId: 'wamid.live',
        channelId: 9,
        traffic: 'incoming',
        message: { type: 'text', text: 'live' },
        status: [{ value: 'received', timestamp: T + 1000 }],
      },
    ]);
    const { totals } = await run();
    expect(totals).toMatchObject({ messagesImported: 0, unreconciled: 0 });
    expect(await prisma.message.count({ where: { conversationId: chat.id } })).toBe(5);
  });
});

describe('Respond.io import from the Data export CSVs alone', () => {
  it('loads contacts, messages and closing notes, crediting staff by the mapping file', async () => {
    // A staff member who signs in with a staff ID and has no email (ADR 0025).
    const lina = await prisma.user.create({
      data: {
        organizationId: account.organizationId,
        branchId: account.branchId,
        loginId: 'lina',
        displayName: 'Lina',
        status: 'active',
      },
    });
    const csvDir = mkdtempSync(join(tmpdir(), 'rio-csv-'));
    mkdirSync(join(csvDir, 'csv'));
    writeFileSync(
      join(csvDir, 'csv', 'contacts.csv'),
      'ContactID,FirstName,LastName,PhoneNumber,Email,Country,Language,Tags,Status,Lifecycle,Assignee,Collaborators,LastInteractionTime,DateTimeCreated,Channels\n' +
        '501,Omar,Ali,971525550000,,AE,en,,closed,Lead,lina@rio.example,,2024-03-01 14:05,2024-03-01 13:59,WhatsApp\n',
    );
    writeFileSync(
      join(csvDir, 'csv', 'messages.csv'),
      [
        'Date & Time,Sender ID,Sender Type,Contact ID,Message ID,Content Type,Message Type,Content,Channel ID,Type,Sub Type',
        '2024-03-01 14:00,501,contact,501,c1,text,message,"{""type"":""text"",""text"":""Salam, visa status?""}",9,,',
        '2024-03-01 14:03,4411,user,501,c3,attachment,message,"{""type"":""attachment"",""attachment"":{""type"":""file"",""url"":""https://cdn.example/v.pdf"",""fileName"":""visa.pdf"",""mimeType"":""application/pdf""}}",9,,',
        '2024-03-01 14:05,4411,user,501,c2,text,message,"{""type"":""text"",""text"":""Approved""}",9,,',
      ].join('\n'),
    );
    writeFileSync(
      join(csvDir, 'csv', 'conversations.csv'),
      'Conversation ID,Contact ID,Assignee,First Assignee,Closed By,DateTime Conversation Closed,Closing Note Summary\n' +
        '1,501,4411,4411,4411,2024-03-01 14:06,"Visa status\nApproved and sent"\n',
    );
    // Respond.io emails to FlyDesk logins, as the owner lists them.
    const assigneesFile = join(csvDir, 'assignees.csv');
    writeFileSync(assigneesFile, 'respondio,flydesk\nLINA@rio.example,Lina\n');
    // The files sit in their own folder with an index, as the server's download left them.
    const mediaDir = join(csvDir, 'files');
    mkdirSync(mediaDir);
    writeFileSync(join(mediaDir, 'c3-1.pdf'), '%PDF visa');
    writeFileSync(
      join(mediaDir, 'index.csv'),
      'message_id,contact_id,url,file,bytes,sha256,error\n' +
        `c3,501,https://cdn.example/v.pdf,/opt/flydesk/migration/respondio-media/c3-1.pdf,9,x,\n` +
        'c9,501,https://www.linkedin.com/x,,,,HTTP 999\n',
    );
    const go = () =>
      importRespondIo({
        dir: csvDir,
        prisma,
        account,
        store,
        clamav: null,
        channelIds: new Set(),
        fetchFiles: false,
        mediaDir,
        assigneesFile,
        csvTimeZone: 'Asia/Dubai',
        dryRun: false,
        log: () => undefined,
      });
    try {
      expect((await go()).totals).toMatchObject({
        contactsRead: 1,
        contactsCreated: 1,
        messagesImported: 3,
        filesSaved: 1,
        notesImported: 1,
        staffUnmatched: 0,
        unreconciled: 0,
      });
      expect((await go()).totals).toMatchObject({
        contactsMatched: 1,
        messagesImported: 0,
        messagesAlreadyThere: 3,
        notesImported: 0,
      });
      const ident = await prisma.contactIdentity.findFirstOrThrow({
        where: { waId: '971525550000' },
      });
      const chat = await prisma.conversation.findFirstOrThrow({
        where: { contactId: ident.contactId },
      });
      // Dubai time 14:05 is 10:05 UTC; the closing note does not become the preview.
      expect(chat).toMatchObject({
        status: 'resolved',
        lastMessagePreview: 'Approved',
        lastMessageAt: new Date('2024-03-01T10:05:00Z'),
        assigneeId: lina.id,
      });
      const sent = await prisma.message.findMany({
        where: { conversationId: chat.id, direction: 'outbound' },
        orderBy: { createdAt: 'asc' },
      });
      // Replies by Respond.io user 4411 are Lina's: that id held the chats of lina@rio.example.
      expect(sent.map((m) => [m.type, m.sentByUserId])).toEqual([
        ['document', lina.id],
        ['text', lina.id],
        ['system', lina.id],
      ]);
      expect(sent[2]).toMatchObject({
        createdAt: new Date('2024-03-01T10:06:00Z'),
        content: { kind: 'system', body: 'Closing note: Visa status\nApproved and sent' },
      });
      const file = await prisma.attachment.findFirstOrThrow({
        where: { conversationId: chat.id },
      });
      expect(file).toMatchObject({ status: 'stored', fileName: 'visa.pdf' });
      expect(new TextDecoder().decode(stored.get(file.storageKey ?? ''))).toBe('%PDF visa');
    } finally {
      rmSync(csvDir, { recursive: true, force: true });
    }
  });

  it('credits replies by a Respond.io user who held no listed chat, and after --until imports only the customer messages FlyDesk missed', async () => {
    const daniel = await prisma.user.create({
      data: {
        organizationId: account.organizationId,
        branchId: account.branchId,
        loginId: 'daniel',
        displayName: 'Daniel',
        status: 'active',
      },
    });
    const csvDir = mkdtempSync(join(tmpdir(), 'rio-ids-'));
    const head =
      'ContactID,FirstName,LastName,PhoneNumber,Email,Country,Language,Tags,Status,Lifecycle,Assignee,Collaborators,LastInteractionTime,DateTimeCreated,Channels\n';
    writeFileSync(
      join(csvDir, 'contacts.csv'),
      head +
        '601,Sara,,971525550601,,AE,en,,open,Lead,dan@rio.example,,,2024-04-01 09:00,WhatsApp\n',
    );
    const rows = Array.from(
      { length: 10 },
      (_, i) =>
        `2024-04-01 10:${String(10 + i)},76224499,user,601,d${String(i)},text,message,"{""type"":""text"",""text"":""Reply ${String(i)}""}",9,,`,
    ).concat(
      // The customer writes after FlyDesk took over: FlyDesk received "Thanks" itself, not "Bye".
      [
        '2024-04-01 10:30,601,contact,601,e1,text,message,"{""type"":""text"",""text"":""Thanks""}",9,,',
      ],
      [
        '2024-04-01 10:31,601,contact,601,e2,text,message,"{""type"":""text"",""text"":""Bye""}",9,,',
      ],
    );
    writeFileSync(
      join(csvDir, 'messages.csv'),
      [
        'Date & Time,Sender ID,Sender Type,Contact ID,Message ID,Content Type,Message Type,Content,Channel ID,Type,Sub Type',
        ...rows,
      ].join('\n'),
    );
    const assigneesFile = join(csvDir, 'staff.csv');
    writeFileSync(assigneesFile, 'dan@rio.example,daniel\n');
    const sara = await prisma.contact.create({
      data: {
        organizationId: account.organizationId,
        branchId: account.branchId,
        displayName: 'Sara',
        identities: {
          create: {
            organizationId: account.organizationId,
            channel: 'whatsapp',
            waId: '971525550601',
            phoneE164: '+971525550601',
          },
        },
      },
    });
    const live = await prisma.conversation.create({
      data: {
        organizationId: account.organizationId,
        branchId: account.branchId,
        channelAccountId: account.id,
        contactId: sara.id,
        status: 'open',
      },
    });
    // As the webhook files it: Meta's time, a few seconds off Respond.io's minute.
    const liveThanks = await prisma.message.create({
      data: {
        createdAt: new Date('2024-04-01T06:30:41Z'),
        organizationId: account.organizationId,
        conversationId: live.id,
        direction: 'inbound',
        type: 'text',
        externalId: 'wamid.LIVE1',
        status: 'delivered',
        content: { kind: 'text', body: 'Thanks' },
      },
    });
    const opts = {
      dir: csvDir,
      prisma,
      account,
      store,
      clamav: null,
      channelIds: new Set<string>(),
      fetchFiles: false,
      assigneesFile,
      csvTimeZone: 'Asia/Dubai',
      // FlyDesk received the number's messages itself from 10:17 Dubai time.
      until: new Date('2024-04-01T06:17:00Z'),
      dryRun: false,
      log: () => undefined,
    };
    try {
      const { totals } = await importRespondIo(opts);
      expect(totals).toMatchObject({
        messagesImported: 11,
        messagesAfterUntil: 2,
        messagesAfterCutoff: 1,
        messagesAfterCutoffAdded: 1,
        staffUnmatched: 0,
        unreconciled: 0,
      });
      const inbound = await prisma.message.findMany({
        where: { conversationId: live.id, direction: 'inbound' },
        orderBy: { createdAt: 'asc' },
      });
      expect(inbound.map((m) => [m.id === liveThanks.id, m.content])).toEqual([
        [true, { kind: 'text', body: 'Thanks' }],
        [false, { kind: 'text', body: 'Bye' }],
      ]);
      // Safe to run again: nothing is added twice.
      const again = await importRespondIo(opts);
      expect(again.totals).toMatchObject({
        messagesImported: 0,
        messagesAlreadyThere: 12,
        unreconciled: 0,
      });
      const ident = await prisma.contactIdentity.findFirstOrThrow({
        where: { waId: '971525550601' },
      });
      const chat = await prisma.conversation.findFirstOrThrow({
        where: { contactId: ident.contactId },
      });
      expect(
        await prisma.message.count({
          where: { conversationId: chat.id, sentByUserId: daniel.id },
        }),
      ).toBe(10);
    } finally {
      rmSync(csvDir, { recursive: true, force: true });
    }
  });
});
