import { createPrismaClient, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox } from '@flydesk/inbox';
import type { StaffPrincipal } from '@flydesk/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { PushMessage, PushSender, SendResult } from '../src/fcm.js';
import { prunePushSent, recipients, sweepAppointmentAlerts, sweepPush } from '../src/jobs/push.js';

/** New-chat notifications (ADR 0029) on a real database, with Firebase replaced by a recorder. */
const WABA = '700000000301';
const PHONE_ID = '800000000301';

let prisma: PrismaClient;
let orgId = '';
let branchId = '';
let salesId = '';
let visaId = '';

class Recorder implements PushSender {
  sent: PushMessage[] = [];
  answer: SendResult = 'sent';
  send(m: PushMessage): Promise<SendResult> {
    this.sent.push(m);
    return Promise.resolve(this.answer);
  }
}

let seq = 0;
async function staff(roleKey: string, departmentId: string) {
  seq++;
  const role = await prisma.role.findUniqueOrThrow({
    where: { organizationId_key: { organizationId: orgId, key: roleKey } },
  });
  const user = await prisma.user.create({
    data: {
      organizationId: orgId,
      branchId,
      departmentId,
      email: `push${seq}@demo.test`,
      displayName: `Push ${seq}`,
      status: 'active',
      roles: { create: { roleId: role.id } },
    },
  });
  const session = await prisma.session.create({
    data: {
      principalType: 'staff',
      userId: user.id,
      stage: 'active',
      accessHash: `a-${seq}-${Date.now()}`,
      accessExpiresAt: new Date(Date.now() + 15 * 60_000),
      refreshHash: `r-${seq}-${Date.now()}`,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
    },
  });
  const device = await prisma.pushDevice.create({
    data: {
      organizationId: orgId,
      userId: user.id,
      sessionId: session.id,
      token: `fcm-token-${seq}-abcdefghijklmnopqrstuvwxyz`,
      platform: 'android',
    },
  });
  return { user, session, device };
}

let wamid = 0;
async function inbound(from: string, body: unknown, ts = Math.floor(Date.now() / 1000)) {
  wamid++;
  const row = await prisma.webhookInbox.create({
    data: {
      provider: 'meta',
      payload: {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: WABA,
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: { display_phone_number: '97145550301', phone_number_id: PHONE_ID },
                  contacts: [{ profile: { name: `Client ${from}` }, wa_id: from }],
                  messages: [
                    { id: `wamid.push.${wamid}`, from, timestamp: String(ts), ...(body as object) },
                  ],
                },
              },
            ],
          },
        ],
      },
    },
  });
  await processWebhookInbox(prisma, row.id);
}

beforeAll(async () => {
  prisma = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  orgId = (await prisma.organization.findFirstOrThrow()).id;
  branchId = (await prisma.branch.findFirstOrThrow()).id;
  salesId = (await prisma.department.findFirstOrThrow({ where: { key: 'sales' } })).id;
  visaId = (await prisma.department.findFirstOrThrow({ where: { key: 'support' } })).id;
  await prisma.channelAccount.create({
    data: {
      organizationId: orgId,
      branchId,
      kind: 'wa_number',
      name: 'Push test',
      wabaId: WABA,
      phoneNumberId: PHONE_ID,
      departmentId: salesId,
    },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

let seller: Awaited<ReturnType<typeof staff>>;
let otherSeller: Awaited<ReturnType<typeof staff>>;
let manager: Awaited<ReturnType<typeof staff>>;

beforeEach(async () => {
  // Earlier tests' messages are already claimed; only this test's new ones notify.
  await sweepPush(prisma, new Recorder());
});

describe('new-chat notifications', () => {
  it('never tells colleagues about a chat on a consultant’s own WhatsApp', () => {
    const person = (userId: string): StaffPrincipal => ({
      kind: 'staff',
      userId,
      organizationId: orgId,
      branchId,
      departmentIds: [salesId],
      teamIds: [],
      grants: [{ key: 'conversation.read', scope: 'own' }],
    });
    const chat = (channelAccount: { onBusinessApp: boolean; ownerUserId: string | null }) =>
      recipients([person('owner'), person('colleague')], {
        id: 'chat',
        organizationId: orgId,
        branchId,
        assigneeId: null,
        departmentId: null,
        channelAccount,
      }).map((p) => p.userId);
    expect(chat({ onBusinessApp: true, ownerUserId: 'owner' })).toEqual(['owner']);
    expect(chat({ onBusinessApp: false, ownerUserId: null })).toEqual(['owner', 'colleague']);
  });

  it('tells everyone who can see an unassigned chat, once, with sound-ready content', async () => {
    seller = await staff('staff', salesId);
    otherSeller = await staff('staff', salesId);
    // Another department's executive: must not hear about a sales chat.
    await staff('staff', visaId);
    manager = await staff('team_leader', salesId);
    // Nobody holds the chat yet: auto-assign is off on this number.
    await inbound('971500000301', { type: 'text', text: { body: 'Hello, UK visa please' } });
    const rec = new Recorder();
    const r = await sweepPush(prisma, rec);
    expect(r).toMatchObject({ messages: 1, sent: 3, invalid: 0, failed: 0 });
    const tokens = rec.sent.map((m) => m.token).sort();
    expect(tokens).toEqual([seller, otherSeller, manager].map((s) => s.device.token).sort());
    expect(rec.sent[0]).toMatchObject({
      title: 'Client 971500000301',
      body: 'Hello, UK visa please',
    });
    expect(rec.sent[0]?.data.url).toMatch(/^\/inbox\?c=[0-9a-f-]{36}$/);
    expect(rec.sent[0]?.tag).toBe(rec.sent[0]?.data.conversationId);

    // Running again sends nothing: each message notifies once.
    const again = new Recorder();
    expect((await sweepPush(prisma, again)).messages).toBe(0);
    expect(again.sent).toHaveLength(0);
  });

  it('tells only the person holding an assigned chat', async () => {
    await inbound('971500000302', { type: 'text', text: { body: 'first' } });
    const chat = await prisma.conversation.findFirstOrThrow({
      where: { contact: { displayName: 'Client 971500000302' } },
    });
    await sweepPush(prisma, new Recorder());
    await prisma.conversation.update({
      where: { id: chat.id },
      data: { assigneeId: seller.user.id },
    });
    await inbound('971500000302', {
      type: 'image',
      image: { id: 'media-1', mime_type: 'image/jpeg', caption: 'passport' },
    });
    const rec = new Recorder();
    await sweepPush(prisma, rec);
    expect(rec.sent.map((m) => m.token)).toEqual([seller.device.token]);
    expect(rec.sent[0]?.body).toBe('📷 Photo: passport');
  });

  it('stops after sign-out, and drops tokens Firebase no longer knows', async () => {
    await prisma.session.update({
      where: { id: otherSeller.session.id },
      data: { revokedAt: new Date(), revokeReason: 'logout' },
    });
    await inbound('971500000303', {
      type: 'audio',
      audio: { id: 'media-2', mime_type: 'audio/ogg' },
    });
    const rec = new Recorder();
    rec.answer = 'invalid_token';
    const r = await sweepPush(prisma, rec);
    expect(rec.sent.map((m) => m.token).sort()).toEqual(
      [seller, manager].map((s) => s.device.token).sort(),
    );
    expect(rec.sent[0]?.body).toBe('🎤 Voice message');
    expect(r.invalid).toBe(2);
    const revoked = await prisma.pushDevice.findMany({ where: { revokedAt: { not: null } } });
    expect(revoked.map((d) => d.id).sort()).toEqual([seller.device.id, manager.device.id].sort());
  });

  it('stays silent for old messages (imports, replays) and prunes its own records', async () => {
    await prisma.pushDevice.updateMany({ data: { revokedAt: null } });
    await inbound('971500000304', { type: 'text', text: { body: 'old' } }, 1_700_000_000);
    const rec = new Recorder();
    expect((await sweepPush(prisma, rec)).messages).toBe(0);
    expect(rec.sent).toHaveLength(0);
    const future = new Date(Date.now() + 3 * 24 * 60 * 60_000);
    expect(await prunePushSent(prisma, future)).toBeGreaterThan(0);
  });
});

describe('appointment alerts (ADR 0045)', () => {
  it('alerts the consultant and the manager once, when the appointment comes within 30 minutes', async () => {
    const consultant = await staff('staff', salesId);
    const boss = await staff('team_leader', salesId);
    const bystander = await staff('staff', salesId);
    await inbound('971500000399', { type: 'text', text: { body: 'call me' } });
    const chat = await prisma.conversation.findFirstOrThrow({
      where: { contact: { displayName: 'Client 971500000399' } },
    });
    const at = (m: number) => new Date(Date.now() + m * 60_000);
    const later = await prisma.appointment.create({
      data: {
        organizationId: orgId,
        conversationId: chat.id,
        ownerId: consultant.user.id,
        managerId: boss.user.id,
        startsAt: at(90),
        customerTimeZone: 'Asia/Kolkata',
        kind: 'google_meet',
      },
    });
    const soon = await prisma.appointment.create({
      data: {
        organizationId: orgId,
        conversationId: chat.id,
        ownerId: consultant.user.id,
        managerId: boss.user.id,
        startsAt: at(25),
        customerTimeZone: 'Asia/Kolkata',
        kind: 'phone',
      },
    });
    const rec = new Recorder();
    const r = await sweepAppointmentAlerts(prisma, rec);
    expect(r.appointments).toBe(1);
    expect(rec.sent.map((m) => m.token).sort()).toEqual(
      [consultant.device.token, boss.device.token].sort(),
    );
    expect(rec.sent.map((m) => m.token)).not.toContain(bystander.device.token);
    expect(rec.sent[0]?.title).toMatch(/^Phone call in 2[45] min$/);
    expect(rec.sent[0]?.body).toContain('Client 971500000399');
    expect(rec.sent[0]?.data.url).toBe(`/appointments?open=${soon.id}`);
    const again = new Recorder();
    await sweepAppointmentAlerts(prisma, again);
    expect(again.sent).toEqual([]);
    expect(
      (await prisma.appointment.findUniqueOrThrow({ where: { id: later.id } })).staffAlertedAt,
    ).toBeNull();
  });
});
