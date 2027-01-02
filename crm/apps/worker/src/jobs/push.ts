import type { PrismaClient } from '@flydesk/db';
import { previewOf } from '@flydesk/inbox';
import {
  scopeFilter,
  type Grant,
  type MessageContent,
  type PermissionKey,
  type StaffPrincipal,
} from '@flydesk/shared';
import type { PushSender } from '../fcm.js';

/** Only messages that reached us this recently notify (imports and replays stay silent). */
export const PUSH_WINDOW_MS = 10 * 60_000;
const READ: PermissionKey = 'conversation.read';

const KIND_LABEL: Record<string, string> = {
  image: '📷 Photo',
  video: '🎥 Video',
  audio: '🎤 Voice message',
  document: '📄 Document',
  sticker: 'Sticker',
  location: '📍 Location',
  contacts: '👤 Contact',
  order: '🛒 Order',
};

/** The notification line for a message, like WhatsApp's: caption or text, else what was sent. */
export function pushBody(content: MessageContent): string {
  const text = previewOf(content).trim();
  const label = KIND_LABEL[content.kind];
  if (content.kind === 'reaction') return `Reacted ${text}`;
  if (label) return text ? `${label}: ${text}` : label;
  return text || 'New message';
}

interface Chat {
  id: string;
  organizationId: string;
  branchId: string;
  assigneeId: string | null;
  departmentId: string | null;
  channelAccount: { onBusinessApp: boolean; ownerUserId: string | null };
}

/** The inbox's own visibility rule (InboxService.allowed) for conversation.read. */
export function canSee(p: StaffPrincipal, c: Chat): boolean {
  if (p.organizationId !== c.organizationId) return false;
  const f = scopeFilter(p, READ);
  if (!f) return false;
  switch (f.kind) {
    case 'all':
      return true;
    case 'branch':
      return c.branchId === f.branchId;
    case 'department':
      return Boolean(c.departmentId && f.departmentIds.includes(c.departmentId));
    case 'team':
    case 'own':
      return (
        c.assigneeId === p.userId ||
        (c.assigneeId === null &&
          (!c.channelAccount.onBusinessApp ||
            c.channelAccount.ownerUserId === null ||
            c.channelAccount.ownerUserId === p.userId) &&
          (c.departmentId === null || p.departmentIds.includes(c.departmentId)))
      );
  }
}

/**
 * Who hears about a message: the person holding the chat, or, while nobody holds it, everyone
 * who can see it in the open queue.
 */
export function recipients(principals: StaffPrincipal[], c: Chat): StaffPrincipal[] {
  if (c.assigneeId) return principals.filter((p) => p.userId === c.assigneeId && canSee(p, c));
  return principals.filter((p) => canSee(p, c));
}

export interface PushSweepResult {
  messages: number;
  sent: number;
  invalid: number;
  failed: number;
}

/**
 * Sends a notification for each new inbound message to the phones that should hear about it.
 * Each message is claimed in push_sent first, so it notifies once even with several workers.
 */
export async function sweepPush(
  prisma: PrismaClient,
  sender: PushSender,
  now = new Date(),
): Promise<PushSweepResult> {
  const result: PushSweepResult = { messages: 0, sent: 0, invalid: 0, failed: 0 };
  const since = new Date(now.getTime() - PUSH_WINDOW_MS);
  const fresh = await prisma.$queryRaw<{ id: string }[]>`
    SELECT m.id FROM messages m
    WHERE m.created_at > ${since}
      AND m.direction = 'inbound'
      AND m.type <> 'system'
      -- Chats on a consultant's phone app are read there (ADR 0034).
      AND m.origin IS NULL
      AND (m.sent_at IS NULL OR m.sent_at > ${since})
      AND NOT EXISTS (SELECT 1 FROM push_sent p WHERE p.message_id = m.id)
    ORDER BY m.created_at ASC
    LIMIT 200`;
  if (!fresh.length) return result;

  const devices = await prisma.pushDevice.findMany({
    where: {
      revokedAt: null,
      session: { revokedAt: null, stage: 'active', expiresAt: { gt: now } },
      user: { status: 'active', deletedAt: null },
    },
    include: {
      user: {
        include: {
          roles: { include: { role: { include: { permissions: true } } } },
          teams: { include: { team: { select: { id: true, departmentId: true } } } },
        },
      },
    },
  });
  const principals = new Map<string, StaffPrincipal>();
  for (const d of devices) {
    if (principals.has(d.userId)) continue;
    const u = d.user;
    const roles = u.roles.map((r) => r.role);
    const departmentIds = new Set(u.teams.map((t) => t.team.departmentId));
    if (u.departmentId) departmentIds.add(u.departmentId);
    principals.set(u.id, {
      kind: 'staff',
      userId: u.id,
      organizationId: u.organizationId,
      branchId: u.branchId,
      departmentIds: [...departmentIds],
      teamIds: u.teams.map((t) => t.team.id),
      grants: roles.flatMap((r) =>
        r.permissions.map((p): Grant => ({
          key: p.permissionKey as Grant['key'],
          scope: p.scope,
          ...(p.approval ? { approval: true } : {}),
        })),
      ),
    });
  }

  for (const { id } of fresh) {
    const claimed = await prisma.$executeRaw`
      INSERT INTO push_sent (message_id) VALUES (${id}::uuid) ON CONFLICT DO NOTHING`;
    if (claimed !== 1) continue;
    result.messages++;
    const message = await prisma.message.findFirst({
      where: { id, createdAt: { gt: since } },
      select: { conversationId: true, content: true },
    });
    if (!message) continue;
    const chat = await prisma.conversation.findUnique({
      where: { id: message.conversationId },
      select: {
        id: true,
        organizationId: true,
        branchId: true,
        assigneeId: true,
        departmentId: true,
        channelAccount: { select: { onBusinessApp: true, ownerUserId: true } },
        contact: { select: { displayName: true } },
      },
    });
    if (!chat) continue;
    const to = new Set(recipients([...principals.values()], chat).map((p) => p.userId));
    if (!to.size) continue;
    const title = chat.contact.displayName.trim() || 'New WhatsApp message';
    const body = pushBody(message.content as unknown as MessageContent).slice(0, 180);
    for (const d of devices) {
      if (!to.has(d.userId)) continue;
      try {
        const r = await sender.send({
          token: d.token,
          platform: d.platform === 'ios' ? 'ios' : 'android',
          title,
          body,
          tag: chat.id,
          data: { conversationId: chat.id, url: `/inbox?c=${chat.id}` },
        });
        if (r === 'sent') result.sent++;
        else if (r === 'invalid_token') {
          result.invalid++;
          await prisma.pushDevice.update({ where: { id: d.id }, data: { revokedAt: now } });
        }
      } catch {
        result.failed++;
      }
    }
  }
  return result;
}

/** push_sent only needs to outlive the window; keep two days for troubleshooting. */
export async function prunePushSent(prisma: PrismaClient, now = new Date()): Promise<number> {
  const r = await prisma.pushSent.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - 2 * 24 * 60 * 60_000) } },
  });
  return r.count;
}

const APPOINTMENT_KIND: Record<string, string> = {
  phone: 'Phone call',
  whatsapp_voice: 'WhatsApp call',
  whatsapp_video: 'WhatsApp video call',
  zoom: 'Zoom meeting',
  google_meet: 'Google Meet',
  in_person: 'Meeting',
};

/**
 * Appointment alerts on the phone (ADR 0045): when an appointment comes within the business's
 * reminder time, its consultant and manager get a notification. Claimed in the row first, so it
 * goes once even with several workers. The open web app rings on its own (the alarms list).
 */
export async function sweepAppointmentAlerts(
  prisma: PrismaClient,
  sender: PushSender,
  now = new Date(),
): Promise<{ appointments: number; sent: number; invalid: number; failed: number }> {
  const result = { appointments: 0, sent: 0, invalid: 0, failed: 0 };
  const settings = new Map(
    (
      await prisma.appointmentSettings.findMany({
        select: { organizationId: true, leadMinutes: true },
      })
    ).map((s) => [s.organizationId, s.leadMinutes]),
  );
  const maxLead = Math.max(30, ...settings.values());
  const due = (
    await prisma.appointment.findMany({
      where: {
        status: 'scheduled',
        staffAlertedAt: null,
        startsAt: { gt: now, lte: new Date(now.getTime() + maxLead * 60_000) },
      },
      select: {
        id: true,
        organizationId: true,
        conversationId: true,
        ownerId: true,
        managerId: true,
        startsAt: true,
        kind: true,
        conversation: { select: { contact: { select: { displayName: true } } } },
      },
      take: 100,
    })
  ).filter(
    (a) => a.startsAt.getTime() - now.getTime() <= (settings.get(a.organizationId) ?? 30) * 60_000,
  );
  for (const a of due) {
    const claimed = await prisma.appointment.updateMany({
      where: { id: a.id, staffAlertedAt: null },
      data: { staffAlertedAt: now },
    });
    if (!claimed.count) continue;
    result.appointments++;
    const people = [a.ownerId, a.managerId].filter((x): x is string => Boolean(x));
    const devices = await prisma.pushDevice.findMany({
      where: {
        userId: { in: people },
        revokedAt: null,
        session: { revokedAt: null, stage: 'active', expiresAt: { gt: now } },
        user: { status: 'active', deletedAt: null },
      },
      include: { user: { select: { timezone: true } } },
    });
    const minutes = Math.max(1, Math.round((a.startsAt.getTime() - now.getTime()) / 60_000));
    for (const d of devices) {
      const time = new Intl.DateTimeFormat('en-GB', {
        hour: 'numeric',
        minute: '2-digit',
        timeZone: d.user.timezone,
      }).format(a.startsAt);
      try {
        const r = await sender.send({
          token: d.token,
          platform: d.platform === 'ios' ? 'ios' : 'android',
          title: `${APPOINTMENT_KIND[a.kind] ?? 'Appointment'} in ${String(minutes)} min`,
          body: `With ${a.conversation.contact.displayName} at ${time}`.slice(0, 180),
          tag: `appointment-${a.id}`,
          data: { conversationId: a.conversationId, url: `/appointments?open=${a.id}` },
        });
        if (r === 'sent') result.sent++;
        else if (r === 'invalid_token') {
          result.invalid++;
          await prisma.pushDevice.update({ where: { id: d.id }, data: { revokedAt: now } });
        }
      } catch {
        result.failed++;
      }
    }
  }
  return result;
}
