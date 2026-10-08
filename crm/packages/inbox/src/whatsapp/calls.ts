import type { CallStatus } from '@flydesk/db';
import { type Account, resolveContact, type Tx, waTime } from './contacts.js';
import {
  type WaCall,
  waCallSchema,
  type WaCallStatus,
  waCallStatusSchema,
  type WaContact,
  type waCallsValueSchema,
} from './payload.js';
import type { z } from 'zod';

/**
 * An incoming call Meta told us about this long ago can no longer be answered (Meta allows about
 * 30 to 60 seconds), so a late or retried webhook files it as missed instead of ringing.
 */
export const RING_WINDOW_MS = 60_000;

export interface CallIngestResult {
  calls: number;
  skipped: string[];
}

type CallsValue = z.infer<typeof waCallsValueSchema>;
type CallAccount = Account & { id: string };

const FINAL: ReadonlySet<CallStatus> = new Set(['completed', 'missed', 'rejected', 'failed']);

/** Files the `calls` webhook field: new incoming calls, our calls' answers, statuses and ends. */
export async function ingestCallsValue(
  tx: Tx,
  account: CallAccount,
  value: CallsValue,
  result: CallIngestResult,
  now = new Date(),
): Promise<void> {
  for (const item of value.calls ?? []) {
    const c = waCallSchema.safeParse(item);
    if (!c.success) {
      result.skipped.push('unreadable call');
      continue;
    }
    if (c.data.event === 'connect') await connect(tx, account, c.data, value.contacts ?? [], now);
    else if (c.data.event === 'terminate') await terminate(tx, account, c.data);
    else {
      result.skipped.push(`call event ${c.data.event} is not handled`);
      continue;
    }
    result.calls++;
  }
  for (const item of value.statuses ?? []) {
    const s = waCallStatusSchema.safeParse(item);
    if (!s.success) {
      result.skipped.push('unreadable call status');
      continue;
    }
    await callStatus(tx, account.id, s.data);
    result.calls++;
  }
}

function find(tx: Tx, channelAccountId: string, externalId: string) {
  return tx.call.findUnique({
    where: { channelAccountId_externalId: { channelAccountId, externalId } },
  });
}

async function connect(
  tx: Tx,
  account: CallAccount,
  c: WaCall,
  contacts: WaContact[],
  now: Date,
): Promise<void> {
  const existing = await find(tx, account.id, c.id);
  // Our own call: the customer's phone answered with its SDP.
  if (c.direction === 'BUSINESS_INITIATED' || c.session?.sdp_type === 'answer') {
    if (existing && c.session?.sdp && !existing.remoteSdp)
      await tx.call.update({ where: { id: existing.id }, data: { remoteSdp: c.session.sdp } });
    return;
  }
  if (existing) return; // Meta retried the webhook.

  const profile =
    contacts.find((x) => c.from_user_id && x.user_id === c.from_user_id) ??
    contacts.find((x) => c.from && x.wa_id === c.from) ??
    (contacts.length === 1 ? contacts[0] : undefined);
  const contactId = await resolveContact(tx, account, {
    bsuid: c.from_user_id ?? profile?.user_id,
    parentBsuid: c.from_parent_user_id ?? profile?.parent_user_id,
    waId: c.from ?? profile?.wa_id,
    username: profile?.username,
    profileName: profile?.profile?.name,
  });
  const conversation = await tx.conversation.upsert({
    where: { channelAccountId_contactId: { channelAccountId: account.id, contactId } },
    create: {
      organizationId: account.organizationId,
      branchId: account.branchId,
      channelAccountId: account.id,
      contactId,
      departmentId: account.departmentId,
    },
    update: {},
  });
  const at = waTime(c.timestamp);
  const late = now.getTime() - at.getTime() > RING_WINDOW_MS;
  await tx.call.create({
    data: {
      organizationId: account.organizationId,
      channelAccountId: account.id,
      conversationId: conversation.id,
      externalId: c.id,
      direction: 'inbound',
      status: late ? 'missed' : 'ringing',
      remoteSdp: c.session?.sdp ?? null,
      createdAt: at,
      ...(late ? { endedAt: now } : {}),
    },
  });
}

function outcomeOf(
  c: WaCall,
  call: { direction: 'inbound' | 'outbound'; status: CallStatus; answeredAt: Date | null },
): 'completed' | 'missed' | 'rejected' | 'failed' {
  const reported = (Array.isArray(c.status) ? c.status.join(' ') : (c.status ?? '')).toLowerCase();
  if (reported.includes('completed') && (c.duration !== undefined || call.answeredAt))
    return 'completed';
  if (call.status === 'rejected') return 'rejected';
  if (call.answeredAt) return reported.includes('failed') ? 'failed' : 'completed';
  // Nobody picked up: our staff for an incoming call, the customer for ours.
  return 'missed';
}

async function terminate(tx: Tx, account: CallAccount, c: WaCall): Promise<void> {
  const call = await find(tx, account.id, c.id);
  if (!call) return;
  const outcome = outcomeOf(c, call);
  const endedAt = c.end_time ? waTime(c.end_time) : waTime(c.timestamp);
  const durationSec =
    outcome === 'completed' ? Math.max(0, Math.round(c.duration ?? call.durationSec ?? 0)) : null;
  // Meta's end-of-call report wins over what we noted when hanging up (length, outcome).
  await tx.call.update({
    where: { id: call.id },
    data: {
      status: outcome,
      endedAt,
      durationSec,
      ...(c.start_time && outcome === 'completed' && !call.answeredAt
        ? { answeredAt: waTime(c.start_time) }
        : {}),
    },
  });
  await recordCallMessage(tx, {
    organizationId: account.organizationId,
    channelAccountId: account.id,
    conversationId: call.conversationId,
    externalId: c.id,
    direction: call.direction,
    outcome,
    durationSec,
    sentById: call.direction === 'outbound' ? call.handledById : null,
    at: endedAt,
  });
}

async function callStatus(tx: Tx, channelAccountId: string, s: WaCallStatus): Promise<void> {
  const call = await find(tx, channelAccountId, s.id);
  if (!call || FINAL.has(call.status)) return;
  const status = s.status.toUpperCase();
  if (status === 'ACCEPTED' && call.status !== 'in_progress')
    await tx.call.update({
      where: { id: call.id },
      data: { status: 'in_progress', answeredAt: waTime(s.timestamp) },
    });
  else if (status === 'REJECTED')
    await tx.call.update({
      where: { id: call.id },
      data: { status: 'rejected', endedAt: waTime(s.timestamp) },
    });
}

export interface CallMessage {
  organizationId: string;
  channelAccountId: string;
  conversationId: string;
  /** Meta's call id, so the entry is added once; null for a call Meta never accepted. */
  externalId: string | null;
  direction: 'inbound' | 'outbound';
  outcome: 'completed' | 'missed' | 'rejected' | 'failed';
  durationSec: number | null;
  sentById: string | null;
  at: Date;
}

/** Adds the "Voice call · 2:15" / "Missed voice call" line to the chat, once per call. */
export async function recordCallMessage(tx: Tx, m: CallMessage): Promise<void> {
  if (m.externalId) {
    const seen = await tx.messageRef.findUnique({
      where: {
        channelAccountId_externalId: {
          channelAccountId: m.channelAccountId,
          externalId: m.externalId,
        },
      },
    });
    if (seen) return;
  }
  const createdAt = new Date();
  const content = {
    kind: 'call' as const,
    direction: m.direction,
    outcome: m.outcome,
    ...(m.durationSec ? { durationSec: m.durationSec } : {}),
  };
  const message = await tx.message.create({
    data: {
      createdAt,
      organizationId: m.organizationId,
      conversationId: m.conversationId,
      direction: m.direction,
      type: 'call',
      externalId: m.externalId,
      status: m.direction === 'inbound' ? 'received' : m.outcome === 'failed' ? 'failed' : 'sent',
      content: content,
      sentByUserId: m.sentById,
      sentAt: m.at,
    },
  });
  if (m.externalId)
    await tx.messageRef.create({
      data: {
        channelAccountId: m.channelAccountId,
        externalId: m.externalId,
        messageId: message.id,
        messageCreatedAt: createdAt,
        conversationId: m.conversationId,
      },
    });
  const conversation = await tx.conversation.findUniqueOrThrow({
    where: { id: m.conversationId },
  });
  const newer = !conversation.lastMessageAt || m.at >= conversation.lastMessageAt;
  const missed = m.direction === 'inbound' && m.outcome !== 'completed';
  await tx.conversation.update({
    where: { id: m.conversationId },
    data: {
      ...(missed ? { unreadCount: { increment: 1 }, status: 'open' } : {}),
      ...(newer
        ? {
            lastMessageAt: m.at,
            lastMessagePreview: '',
            lastMessageDir: m.direction,
            lastMessageKind: 'call',
          }
        : {}),
      version: { increment: 1 },
    },
  });
}
