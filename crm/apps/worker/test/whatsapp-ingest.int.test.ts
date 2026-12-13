import { createPrismaClient, type Prisma, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox } from '@flydesk/inbox';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sweepWebhooks } from '../src/jobs/webhooks.js';

/**
 * Filing Meta webhooks on a real database. Payload shapes follow the Meta docs recorded in
 * docs/integrations/meta-whatsapp.md.
 */
const WABA = '700000000001';
const PHONE_ID = '800000000001';

let prisma: PrismaClient;
let accountId = '';

function webhook(value: Record<string, unknown>, wabaId = WABA): Prisma.InputJsonValue {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: wabaId,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '97145550101', phone_number_id: PHONE_ID },
              ...value,
            },
          },
        ],
      },
    ],
  };
}

async function deliver(payload: Prisma.InputJsonValue) {
  const row = await prisma.webhookInbox.create({ data: { provider: 'meta', payload } });
  const result = await processWebhookInbox(prisma, row.id);
  return { id: row.id, result };
}

function text(id: string, body: string, ts: number, who: Record<string, string>) {
  return { id, timestamp: String(ts), type: 'text', text: { body }, ...who };
}

async function identity(where: Prisma.ContactIdentityWhereInput) {
  return prisma.contactIdentity.findFirstOrThrow({ where, include: { contact: true } });
}

beforeAll(async () => {
  prisma = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  const org = await prisma.organization.findFirstOrThrow();
  const branch = await prisma.branch.findFirstOrThrow();
  const sales = await prisma.department.findFirstOrThrow({ where: { key: 'sales' } });
  accountId = (
    await prisma.channelAccount.create({
      data: {
        organizationId: org.id,
        branchId: branch.id,
        kind: 'wa_number',
        name: 'Main',
        wabaId: WABA,
        phoneNumberId: PHONE_ID,
        departmentId: sales.id,
      },
    })
  ).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('incoming messages', () => {
  const T = 1_790_000_000;

  it('creates the contact, chat and message, and files it only once', async () => {
    const payload = webhook({
      contacts: [{ profile: { name: 'Ravi Kumar' }, wa_id: '971501110001', user_id: 'AE.1001' }],
      messages: [
        text('wamid.1', 'Hello, I need a UK visa', T, {
          from: '971501110001',
          from_user_id: 'AE.1001',
        }),
      ],
    });
    const first = await deliver(payload);
    expect(first.result).toMatchObject({ messages: 1, duplicates: 0, skipped: [] });
    // Meta retries: the same message again is recognised.
    const again = await deliver(payload);
    expect(again.result).toMatchObject({ messages: 0, duplicates: 1 });

    const id = await identity({ bsuid: 'AE.1001' });
    expect(id).toMatchObject({
      waId: '971501110001',
      phoneE164: '+971501110001',
      profileName: 'Ravi Kumar',
    });
    expect(id.contact.displayName).toBe('Ravi Kumar');
    const chat = await prisma.conversation.findFirstOrThrow({ where: { contactId: id.contactId } });
    expect(chat).toMatchObject({
      channelAccountId: accountId,
      unreadCount: 1,
      lastMessagePreview: 'Hello, I need a UK visa',
      lastMessageDir: 'inbound',
      lastMessageKind: 'text',
      status: 'open',
    });
    expect(chat.lastInboundAt?.getTime()).toBe(T * 1000);
    expect(chat.departmentId).not.toBeNull();
    const msgs = await prisma.message.findMany({ where: { conversationId: chat.id } });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({
      direction: 'inbound',
      status: 'received',
      externalId: 'wamid.1',
      content: { kind: 'text', body: 'Hello, I need a UK visa' },
    });
    const inbox = await prisma.webhookInbox.findUniqueOrThrow({ where: { id: first.id } });
    expect(inbox.processedAt).not.toBeNull();
  });

  it('matches on BSUID when Meta leaves the phone out', async () => {
    await deliver(
      webhook({
        contacts: [{ profile: { name: 'Ravi K' }, user_id: 'AE.1001' }],
        messages: [text('wamid.2', 'Any update?', T + 60, { from_user_id: 'AE.1001' })],
      }),
    );
    const ids = await prisma.contactIdentity.findMany({ where: { bsuid: 'AE.1001' } });
    expect(ids).toHaveLength(1);
    const chat = await prisma.conversation.findFirstOrThrow({
      where: { contactId: ids[0]?.contactId },
    });
    expect(chat).toMatchObject({ unreadCount: 2, lastMessagePreview: 'Any update?' });
  });

  it('fills in the BSUID on a contact first known by phone', async () => {
    await deliver(
      webhook({
        contacts: [{ profile: { name: 'Sara' }, wa_id: '971502220002' }],
        messages: [text('wamid.3', 'Hi', T, { from: '971502220002' })],
      }),
    );
    await deliver(
      webhook({
        contacts: [{ profile: { name: 'Sara' }, wa_id: '971502220002', user_id: 'AE.2002' }],
        messages: [
          text('wamid.4', 'Hi again', T + 5, { from: '971502220002', from_user_id: 'AE.2002' }),
        ],
      }),
    );
    const ids = await prisma.contactIdentity.findMany({ where: { waId: '971502220002' } });
    expect(ids).toHaveLength(1);
    expect(ids[0]?.bsuid).toBe('AE.2002');
  });

  it('never merges two WhatsApp users just because they share a phone number', async () => {
    await deliver(
      webhook({
        contacts: [{ profile: { name: 'New owner' }, wa_id: '971502220002', user_id: 'AE.9999' }],
        messages: [
          text('wamid.5', 'Hello', T + 10, { from: '971502220002', from_user_id: 'AE.9999' }),
        ],
      }),
    );
    const ids = await prisma.contactIdentity.findMany({ where: { waId: '971502220002' } });
    expect(new Set(ids.map((i) => i.contactId)).size).toBe(2);
  });

  it('keeps the newest message as the chat preview when messages arrive out of order', async () => {
    const who = { from: '971503330003', from_user_id: 'AE.3003' };
    const contacts = [{ profile: { name: 'Omar' }, wa_id: who.from, user_id: who.from_user_id }];
    await deliver(webhook({ contacts, messages: [text('wamid.6', 'second', T + 100, who)] }));
    await deliver(webhook({ contacts, messages: [text('wamid.7', 'first', T + 50, who)] }));
    const id = await identity({ bsuid: 'AE.3003' });
    const chat = await prisma.conversation.findFirstOrThrow({ where: { contactId: id.contactId } });
    expect(chat.lastMessagePreview).toBe('second');
    expect(chat.lastInboundAt?.getTime()).toBe((T + 100) * 1000);
    expect(chat.unreadCount).toBe(2);
  });

  it('records media for download, and keeps odd message types visible', async () => {
    const who = { from: '971504440004', from_user_id: 'AE.4004' };
    await deliver(
      webhook({
        contacts: [{ profile: { name: 'Lina' }, wa_id: who.from, user_id: who.from_user_id }],
        messages: [
          {
            ...who,
            id: 'wamid.8',
            timestamp: String(T),
            type: 'document',
            document: {
              id: 'media-1',
              mime_type: 'application/pdf',
              sha256: 'abc',
              filename: 'passport.pdf',
              caption: 'My passport',
            },
          },
          { ...who, id: 'wamid.9', timestamp: String(T + 1), type: 'mystery_new_type' },
        ],
      }),
    );
    const att = await prisma.attachment.findFirstOrThrow({ where: { externalMediaId: 'media-1' } });
    expect(att).toMatchObject({
      kind: 'document',
      mimeType: 'application/pdf',
      fileName: 'passport.pdf',
      status: 'pending',
    });
    const odd = await prisma.messageRef.findUniqueOrThrow({
      where: {
        channelAccountId_externalId: { channelAccountId: accountId, externalId: 'wamid.9' },
      },
    });
    const msg = await prisma.message.findUniqueOrThrow({
      where: { id_createdAt: { id: odd.messageId, createdAt: odd.messageCreatedAt } },
    });
    expect(msg.content).toEqual({ kind: 'unsupported', providerType: 'mystery_new_type' });
  });

  it('skips numbers that are not connected, or that belong to another account', async () => {
    const other = await deliver({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: WABA,
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: '111111111111' },
                messages: [text('wamid.x', 'hi', T, { from: '971500000000' })],
              },
            },
          ],
        },
      ],
    });
    expect(other.result?.skipped).toEqual(['number 111111111111 is not connected in FlyDesk']);
    const wrongWaba = await deliver(
      webhook({ messages: [text('wamid.y', 'hi', T, { from: '971500000000' })] }, '123456789'),
    );
    expect(wrongWaba.result?.skipped[0]).toContain('belongs to another WhatsApp account');
    expect(
      await prisma.messageRef.count({ where: { externalId: { in: ['wamid.x', 'wamid.y'] } } }),
    ).toBe(0);
  });
});

describe('delivery statuses', () => {
  let key: { id: string; createdAt: Date };

  beforeAll(async () => {
    const chat = await prisma.conversation.findFirstOrThrow({
      where: { channelAccountId: accountId },
    });
    const createdAt = new Date();
    const msg = await prisma.message.create({
      data: {
        createdAt,
        organizationId: chat.organizationId,
        conversationId: chat.id,
        direction: 'outbound',
        type: 'text',
        externalId: 'wamid.out1',
        status: 'queued',
        content: { kind: 'text', body: 'Thanks, we will call you' },
      },
    });
    await prisma.messageRef.create({
      data: {
        channelAccountId: accountId,
        externalId: 'wamid.out1',
        messageId: msg.id,
        messageCreatedAt: createdAt,
        conversationId: chat.id,
      },
    });
    key = { id: msg.id, createdAt };
  });

  const status = (s: string, ts: number, extra: Record<string, unknown> = {}) =>
    webhook({
      statuses: [
        {
          id: 'wamid.out1',
          status: s,
          timestamp: String(ts),
          recipient_user_id: 'AE.1001',
          ...extra,
        },
      ],
    });

  it('moves forward only, even when statuses arrive out of order', async () => {
    const T = 1_790_001_000;
    await deliver(status('read', T + 20));
    await deliver(status('sent', T));
    await deliver(status('delivered', T + 10));
    const msg = await prisma.message.findUniqueOrThrow({ where: { id_createdAt: key } });
    expect(msg.status).toBe('read');
    expect(msg.sentAt?.getTime()).toBe(T * 1000);
    expect(msg.readAt?.getTime()).toBe((T + 20) * 1000);
    expect(msg.deliveredAt).not.toBeNull();
    // A late failure after delivery does not undo it.
    await deliver(status('failed', T + 30, { errors: [{ code: 131000, title: 'x' }] }));
    const still = await prisma.message.findUniqueOrThrow({ where: { id_createdAt: key } });
    expect(still.status).toBe('read');
    expect(await prisma.messageStatusEvent.count({ where: { externalId: 'wamid.out1' } })).toBe(4);
  });

  it('keeps statuses for messages another tool sent (e.g. Respond.io) without failing', async () => {
    const r = await deliver(
      webhook({
        statuses: [{ id: 'wamid.respondio', status: 'delivered', timestamp: '1790000000' }],
      }),
    );
    expect(r.result).toMatchObject({ statuses: 1, skipped: [] });
    expect(
      await prisma.messageStatusEvent.count({ where: { externalId: 'wamid.respondio' } }),
    ).toBe(1);
  });
});

describe('the safety net', () => {
  it('processes stored webhooks whose queue job never ran', async () => {
    const row = await prisma.webhookInbox.create({
      data: {
        provider: 'meta',
        receivedAt: new Date(Date.now() - 5 * 60_000),
        payload: webhook({
          contacts: [{ profile: { name: 'Late' }, wa_id: '971505550005', user_id: 'AE.5005' }],
          messages: [
            text('wamid.late', 'hello?', 1_790_000_500, {
              from: '971505550005',
              from_user_id: 'AE.5005',
            }),
          ],
        }),
      },
    });
    const r = await sweepWebhooks(prisma);
    expect(r.processed).toBeGreaterThanOrEqual(1);
    const after = await prisma.webhookInbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.processedAt).not.toBeNull();
    await identity({ bsuid: 'AE.5005' });
  });
});

describe('sharing new chats (ADR 0027)', () => {
  const T = 1_790_100_000;
  const say = (wamid: string, waId: string, at: number) =>
    deliver(
      webhook({
        contacts: [{ profile: { name: `C ${waId}` }, wa_id: waId }],
        messages: [text(wamid, 'Hi', at, { from: waId })],
      }),
    );
  const holder = async (waId: string) => {
    const id = await identity({ waId });
    return (await prisma.conversation.findFirstOrThrow({ where: { contactId: id.contactId } }))
      .assigneeId;
  };

  it('hands new customers to the chosen person with the fewest open chats', async () => {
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
    const lina = await person('lina@share.test');
    const omar = await person('omar@share.test');
    await prisma.channelAccount.update({
      where: { id: accountId },
      data: { autoAssignUserIds: [lina.id, omar.id] },
    });

    await say('wamid.share1', '971560000001', T);
    await say('wamid.share2', '971560000002', T + 1);
    await say('wamid.share3', '971560000003', T + 2);
    expect(await holder('971560000001')).toBe(lina.id);
    expect(await holder('971560000002')).toBe(omar.id);
    expect(await holder('971560000003')).toBe(lina.id);

    // A returning customer stays with the person who helped them, even after the chat closed.
    const id = await identity({ waId: '971560000002' });
    await prisma.conversation.updateMany({
      where: { contactId: id.contactId },
      data: { status: 'resolved' },
    });
    await say('wamid.share4', '971560000002', T + 10);
    expect(await holder('971560000002')).toBe(omar.id);

    // When that person has left, the customer goes to someone still here.
    await prisma.user.update({ where: { id: omar.id }, data: { status: 'offboarded' } });
    await say('wamid.share5', '971560000002', T + 20);
    expect(await holder('971560000002')).toBe(lina.id);
    expect(
      await prisma.auditLog.count({ where: { action: 'conversation.auto_assigned' } }),
    ).toBeGreaterThanOrEqual(4);

    // Switched off: new chats wait in the queue again.
    await prisma.channelAccount.update({
      where: { id: accountId },
      data: { autoAssignUserIds: [] },
    });
    await say('wamid.share6', '971560000009', T + 30);
    expect(await holder('971560000009')).toBeNull();
  });
});

describe('sharing new chats by ad (ADR 0028)', () => {
  const T = 1_790_200_000;
  const fromAd = (wamid: string, waId: string, at: number, sourceId: string, headline: string) =>
    deliver(
      webhook({
        contacts: [{ profile: { name: `A ${waId}` }, wa_id: waId }],
        messages: [
          {
            ...text(wamid, 'Is this offer still open?', at, { from: waId }),
            referral: {
              source_url: 'https://fb.me/abc',
              source_id: sourceId,
              source_type: 'ad',
              headline,
              body: 'Apply today',
              media_type: 'image',
              image_url: 'https://scontent.example/ad.jpg',
              ctwa_clid: 'clid1',
            },
          },
        ],
      }),
    );
  const chatOf = async (waId: string) => {
    const id = await identity({ waId });
    return prisma.conversation.findFirstOrThrow({ where: { contactId: id.contactId } });
  };

  it('records the ad, and gives its new chats to the people chosen for it', async () => {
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
    const maya = await person('maya@ads.test');
    const karim = await person('karim@ads.test');
    // The number shares with Karim; the ad is not set yet, so its first chat follows the number.
    await prisma.channelAccount.update({
      where: { id: accountId },
      data: { autoAssignUserIds: [karim.id] },
    });
    await fromAd('wamid.ad1', '971570000001', T, '120210000000001', 'UK visit visa');
    const ad = await prisma.adSource.findFirstOrThrow({ where: { sourceId: '120210000000001' } });
    expect(ad).toMatchObject({
      sourceType: 'ad',
      headline: 'UK visit visa',
      body: 'Apply today',
      sourceUrl: 'https://fb.me/abc',
      thumbnailUrl: 'https://scontent.example/ad.jpg',
    });
    expect(await chatOf('971570000001')).toMatchObject({ assigneeId: karim.id, adSourceId: ad.id });

    // Maya answers this ad from now on; a returning customer still keeps Karim.
    await prisma.adSource.update({ where: { id: ad.id }, data: { assignUserIds: [maya.id] } });
    await fromAd('wamid.ad2', '971570000002', T + 5, '120210000000001', 'UK visit visa');
    expect((await chatOf('971570000002')).assigneeId).toBe(maya.id);
    await fromAd('wamid.ad3', '971570000001', T + 6, '120210000000001', 'UK visit visa');
    expect((await chatOf('971570000001')).assigneeId).toBe(karim.id);
    expect(await prisma.adSource.count({ where: { sourceId: '120210000000001' } })).toBe(1);

    // A plain message keeps the chat's ad; a later ad replaces it.
    await deliver(
      webhook({
        contacts: [{ profile: { name: 'A' }, wa_id: '971570000002' }],
        messages: [text('wamid.ad4', 'Thanks', T + 7, { from: '971570000002' })],
      }),
    );
    expect((await chatOf('971570000002')).adSourceId).toBe(ad.id);
    await fromAd('wamid.ad5', '971570000002', T + 8, '120210000000002', 'Schengen tour');
    const second = await prisma.adSource.findFirstOrThrow({
      where: { sourceId: '120210000000002' },
    });
    expect((await chatOf('971570000002')).adSourceId).toBe(second.id);

    await prisma.channelAccount.update({
      where: { id: accountId },
      data: { autoAssignUserIds: [] },
    });
  });
});

describe('lead automation for WhatsApp (ADR 0052)', () => {
  const T = 1_790_300_000;
  const chatOf = async (waId: string) => {
    const id = await identity({ waId });
    return prisma.conversation.findFirstOrThrow({ where: { contactId: id.contactId } });
  };

  it('routes by the ad clicked, then by words in the first message, then to the queue', async () => {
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
    const visa = await person('visa@routing.test');
    const loans = await person('loans@routing.test');
    const rule = (
      name: string,
      field: string,
      operator: string,
      values: string[],
      userId: string,
    ) =>
      prisma.leadRoutingRule.create({
        data: {
          organizationId: org.id,
          kind: 'whatsapp',
          name,
          enabled: true,
          priority: 10,
          stage: field === 'referral' ? 'wa_referral' : 'keyword',
          conditions: { match: 'all', conditions: [{ field, operator, values }] },
          actions: { userId },
        },
      });
    await rule('Golden visa ad', 'referral', 'contains', ['golden visa'], visa.id);
    await rule('Mortgage words', 'message', 'contains_any', ['mortgage', 'home loan'], loans.id);
    await prisma.appSetting.upsert({
      where: { organizationId_key: { organizationId: org.id, key: 'lead_routing.settings' } },
      update: { value: { enabled: true } },
      create: { organizationId: org.id, key: 'lead_routing.settings', value: { enabled: true } },
    });

    // Click-to-WhatsApp ad: the ad's headline decides.
    await deliver(
      webhook({
        contacts: [{ profile: { name: 'Ad lead' }, wa_id: '971580000001' }],
        messages: [
          {
            ...text('wamid.rt1', 'Hi', T, { from: '971580000001' }),
            referral: {
              source_url: 'https://fb.me/gv',
              source_id: '120210000000099',
              source_type: 'ad',
              headline: 'Golden Visa in 30 days',
              body: 'Apply now',
            },
          },
        ],
      }),
    );
    expect((await chatOf('971580000001')).assigneeId).toBe(visa.id);

    // A keyword in the first message.
    await deliver(
      webhook({
        contacts: [{ profile: { name: 'Loan lead' }, wa_id: '971580000002' }],
        messages: [
          text('wamid.rt2', 'I need a home loan for a villa', T + 1, { from: '971580000002' }),
        ],
      }),
    );
    const loanChat = await chatOf('971580000002');
    expect(loanChat.assigneeId).toBe(loans.id);
    // Keywords match whole words, so "homeloan" is not "home loan".
    await deliver(
      webhook({
        contacts: [{ profile: { name: 'Other' }, wa_id: '971580000003' }],
        messages: [text('wamid.rt3', 'Hello, homeloan?', T + 2, { from: '971580000003' })],
      }),
    );
    expect((await chatOf('971580000003')).assigneeId).toBeNull();
    const queued = await prisma.leadIntake.findFirstOrThrow({
      where: { conversationId: (await chatOf('971580000003')).id },
    });
    expect(queued.status).toBe('unassigned');

    // The same message delivered again by Meta is not a second lead.
    await deliver(
      webhook({
        contacts: [{ profile: { name: 'Loan lead' }, wa_id: '971580000002' }],
        messages: [
          text('wamid.rt2', 'I need a home loan for a villa', T + 1, { from: '971580000002' }),
        ],
      }),
    );
    expect(await prisma.leadIntake.count({ where: { conversationId: loanChat.id } })).toBe(1);
    const intake = await prisma.leadIntake.findFirstOrThrow({
      where: { conversationId: loanChat.id },
    });
    expect(intake).toMatchObject({ status: 'assigned', stage: 'keyword', assigneeId: loans.id });

    await prisma.appSetting.update({
      where: { organizationId_key: { organizationId: org.id, key: 'lead_routing.settings' } },
      data: { value: { enabled: false } },
    });
  });
});
