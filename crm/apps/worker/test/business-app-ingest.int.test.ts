import { createPrismaClient, type Prisma, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox } from '@flydesk/inbox';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

/**
 * A consultant's WhatsApp Business app number mirrored into the CRM (ADR 0034). Payload shapes
 * follow Meta's coexistence page as recorded in docs/integrations/meta-whatsapp-business-app.md.
 */
const WABA = '700000000034';
const PHONE_ID = '800000000034';
const BUSINESS = '971500000034';

let prisma: PrismaClient;
let accountId = '';
let saraId = '';
let ahmedId = '';

function webhook(field: string, value: Record<string, unknown>, entryId = WABA) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: entryId,
        changes: [
          {
            field,
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: BUSINESS, phone_number_id: PHONE_ID },
              ...value,
            },
          },
        ],
      },
    ],
  } as Prisma.InputJsonValue;
}

async function deliver(payload: Prisma.InputJsonValue) {
  const row = await prisma.webhookInbox.create({ data: { provider: 'meta', payload } });
  return processWebhookInbox(prisma, row.id);
}

async function chatFor(bsuid: string) {
  const id = await prisma.contactIdentity.findFirstOrThrow({ where: { bsuid } });
  return prisma.conversation.findFirstOrThrow({
    where: { contactId: id.contactId, channelAccountId: accountId },
  });
}

beforeAll(async () => {
  prisma = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  const org = await prisma.organization.findFirstOrThrow();
  const branch = await prisma.branch.findFirstOrThrow();
  const person = (email: string) =>
    prisma.user.create({
      data: {
        organizationId: org.id,
        branchId: branch.id,
        email,
        displayName: email,
        status: 'active',
      },
    });
  saraId = (await person('sara@phone.test')).id;
  ahmedId = (await person('ahmed@phone.test')).id;
  accountId = (
    await prisma.channelAccount.create({
      data: {
        organizationId: org.id,
        branchId: branch.id,
        kind: 'wa_number',
        name: 'Sara phone',
        wabaId: WABA,
        phoneNumberId: PHONE_ID,
        onBusinessApp: true,
        ownerUserId: saraId,
        autoAssignUserIds: [saraId],
        linkedAt: new Date(),
      },
    })
  ).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('live messages on the phone app', () => {
  const T = 1_795_000_000;

  it('files what the consultant sends from the phone as theirs, once', async () => {
    const payload = webhook('smb_message_echoes', {
      contacts: [{ wa_id: '971501230001', user_id: 'AE.P1' }],
      message_echoes: [
        {
          from: BUSINESS,
          to: '971501230001',
          to_user_id: 'AE.P1',
          id: 'wamid.echo1',
          timestamp: String(T),
          type: 'text',
          text: { body: 'Hi, Sara here from the phone' },
        },
      ],
    });
    expect(await deliver(payload)).toMatchObject({ messages: 1, duplicates: 0, skipped: [] });
    expect(await deliver(payload)).toMatchObject({ messages: 0, duplicates: 1 });

    const chat = await chatFor('AE.P1');
    expect(chat).toMatchObject({
      assigneeId: saraId,
      unreadCount: 0,
      lastMessageDir: 'outbound',
      lastMessagePreview: 'Hi, Sara here from the phone',
    });
    // The consultant's own message never opens the Cloud API window.
    expect(chat.lastInboundAt).toBeNull();
    const [m] = await prisma.message.findMany({ where: { conversationId: chat.id } });
    expect(m).toMatchObject({
      direction: 'outbound',
      status: 'sent',
      origin: 'business_app',
      sentByUserId: saraId,
      externalId: 'wamid.echo1',
    });
    const handed = await prisma.conversationAssignment.findFirstOrThrow({
      where: { conversationId: chat.id },
    });
    expect(handed).toMatchObject({ toUserId: saraId, method: 'business_app' });
  });

  it('files the customer’s replies on that number as unread, without notifications', async () => {
    await deliver(
      webhook('messages', {
        contacts: [{ profile: { name: 'Nadia' }, wa_id: '971501230001', user_id: 'AE.P1' }],
        messages: [
          {
            from: '971501230001',
            from_user_id: 'AE.P1',
            id: 'wamid.in1',
            timestamp: String(T + 60),
            type: 'text',
            text: { body: 'Thanks!' },
          },
        ],
      }),
    );
    const chat = await chatFor('AE.P1');
    // Unread since consultants work these chats in the CRM (ADR 0062).
    expect(chat).toMatchObject({ assigneeId: saraId, unreadCount: 1, lastMessageDir: 'inbound' });
    const m = await prisma.message.findFirstOrThrow({ where: { externalId: 'wamid.in1' } });
    // origin keeps it out of the push sweep (apps/worker/src/jobs/push.ts).
    expect(m).toMatchObject({ direction: 'inbound', origin: 'business_app' });
  });

  it('gives a chat back to the owner if someone else held it', async () => {
    const chat = await chatFor('AE.P1');
    await prisma.conversation.update({ where: { id: chat.id }, data: { assigneeId: ahmedId } });
    await deliver(
      webhook('smb_message_echoes', {
        message_echoes: [
          {
            from: BUSINESS,
            to: '971501230001',
            to_user_id: 'AE.P1',
            id: 'wamid.echo2',
            timestamp: String(T + 120),
            type: 'text',
            text: { body: 'Following up' },
          },
        ],
      }),
    );
    expect((await chatFor('AE.P1')).assigneeId).toBe(saraId);
  });
});

describe('history import', () => {
  const T = 1_780_000_000;

  it('files past chats in both directions, with the right statuses and progress', async () => {
    const r = await deliver(
      webhook('history', {
        history: [
          {
            metadata: { phase: 1, chunk_order: 1, progress: 40 },
            threads: [
              {
                id: '971501230002',
                context: { wa_id: '971501230002', user_id: 'AE.P2' },
                messages: [
                  {
                    from: '971501230002',
                    from_user_id: 'AE.P2',
                    id: 'wamid.h1',
                    timestamp: String(T),
                    type: 'text',
                    text: { body: 'Is the robot still available?' },
                    history_context: { status: 'read' },
                  },
                  {
                    from: BUSINESS,
                    to: '971501230002',
                    id: 'wamid.h2',
                    timestamp: String(T + 30),
                    type: 'text',
                    text: { body: 'Yes, I will send details' },
                    history_context: { status: 'read' },
                  },
                  {
                    from: BUSINESS,
                    to: '971501230002',
                    id: 'wamid.h3',
                    timestamp: String(T + 60),
                    type: 'media_placeholder',
                    history_context: { status: 'delivered' },
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    expect(r).toMatchObject({ messages: 3, skipped: [] });
    const chat = await chatFor('AE.P2');
    expect(chat).toMatchObject({ assigneeId: saraId, unreadCount: 0 });
    const msgs = await prisma.message.findMany({
      where: { conversationId: chat.id },
      orderBy: { sentAt: 'asc' },
    });
    expect(msgs.map((m) => [m.externalId, m.direction, m.status, m.origin])).toEqual([
      ['wamid.h1', 'inbound', 'received', 'history'],
      ['wamid.h2', 'outbound', 'read', 'history'],
      ['wamid.h3', 'outbound', 'delivered', 'history'],
    ]);
    expect(msgs[1]?.sentByUserId).toBe(saraId);
    expect(msgs[2]?.content).toMatchObject({
      kind: 'unsupported',
      providerType: 'media_placeholder',
    });
    const account = await prisma.channelAccount.findUniqueOrThrow({ where: { id: accountId } });
    expect(account.historyProgress).toBe(40);
  });

  it('turns a placeholder into the real photo when Meta sends its media id', async () => {
    const r = await deliver(
      webhook('history', {
        messages: [
          {
            from: BUSINESS,
            to: '971501230002',
            id: 'wamid.h3',
            timestamp: String(T + 60),
            type: 'image',
            image: { caption: 'Brochure', mime_type: 'image/jpeg', sha256: 'abc', id: 'media.h3' },
          },
        ],
      }),
    );
    expect(r).toMatchObject({ messages: 1, duplicates: 0 });
    const m = await prisma.message.findFirstOrThrow({ where: { externalId: 'wamid.h3' } });
    expect(m).toMatchObject({ type: 'image', content: { kind: 'image', caption: 'Brochure' } });
    const att = await prisma.attachment.findFirstOrThrow({ where: { messageId: m.id } });
    expect(att).toMatchObject({ externalMediaId: 'media.h3', status: 'pending' });
  });

  it('records when the consultant turned history sharing off', async () => {
    await deliver(
      webhook('history', {
        history: [
          {
            errors: [
              {
                code: 2593109,
                title: 'History sync is turned off by the business from the WhatsApp Business App',
                message:
                  'History sync is turned off by the business from the WhatsApp Business App',
                error_data: { details: 'History sharing is turned off by the business' },
              },
            ],
          },
        ],
      }),
    );
    const account = await prisma.channelAccount.findUniqueOrThrow({ where: { id: accountId } });
    expect(account.syncError).toMatch(/turned off history sharing/);
  });
});

describe('contacts and the link itself', () => {
  it('adds the phone’s contacts without opening chats', async () => {
    const r = await deliver(
      webhook('smb_app_state_sync', {
        state_sync: [
          {
            type: 'contact',
            contact: {
              full_name: 'Omar Khalid',
              first_name: 'Omar',
              phone_number: '971501230003',
              user_id: 'AE.P3',
            },
            action: 'add',
            metadata: { timestamp: '1795000000' },
          },
          {
            type: 'contact',
            contact: { phone_number: '971501230009', user_id: 'AE.P9' },
            action: 'remove',
            metadata: { timestamp: '1795000000' },
          },
        ],
      }),
    );
    expect(r).toMatchObject({ contacts: 1, skipped: [] });
    const id = await prisma.contactIdentity.findFirstOrThrow({
      where: { bsuid: 'AE.P3' },
      include: { contact: true },
    });
    expect(id).toMatchObject({ waId: '971501230003', profileName: 'Omar Khalid' });
    expect(await prisma.conversation.count({ where: { contactId: id.contactId } })).toBe(0);
    expect(await prisma.contactIdentity.count({ where: { bsuid: 'AE.P9' } })).toBe(0);
  });

  it('marks the number disconnected and reconnected', async () => {
    await deliver(
      webhook(
        'account_update',
        {
          event: 'PARTNER_REMOVED',
          waba_info: { waba_id: WABA, owner_business_id: '1' },
          disconnection_info: { reason: 'PRIMARY_INACTIVITY', initiated_by: 'SYSTEM' },
        },
        '999000',
      ),
    );
    let account = await prisma.channelAccount.findUniqueOrThrow({ where: { id: accountId } });
    expect(account.disconnectReason).toBe('PRIMARY_INACTIVITY');
    expect(account.disconnectedAt).not.toBeNull();

    await deliver(webhook('account_update', { event: 'ACCOUNT_RECONNECTED' }));
    account = await prisma.channelAccount.findUniqueOrThrow({ where: { id: accountId } });
    expect(account.disconnectedAt).toBeNull();
    expect(account.disconnectReason).toBeNull();
  });

  it('ignores phone-app fields for an ordinary API number', async () => {
    await prisma.channelAccount.update({
      where: { id: accountId },
      data: { onBusinessApp: false },
    });
    const r = await deliver(
      webhook('smb_message_echoes', {
        message_echoes: [
          {
            from: BUSINESS,
            to: '971501230004',
            id: 'wamid.echo-api',
            timestamp: '1795000500',
            type: 'text',
            text: { body: 'x' },
          },
        ],
      }),
    );
    expect(r?.messages).toBe(0);
    expect(r?.skipped.join()).toMatch(/not on the phone app/);
    await prisma.channelAccount.update({ where: { id: accountId }, data: { onBusinessApp: true } });
  });
});
