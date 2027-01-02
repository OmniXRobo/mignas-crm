import { Inject, Injectable } from '@nestjs/common';
import { type Prisma, recordAssignment } from '@flydesk/db';
import { recordCallMessage, RING_WINDOW_MS } from '@flydesk/inbox';
import type { CallConfig, CallView, MessageView } from '@flydesk/shared';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ENV, type Env } from '../config/env.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GraphClient } from '../whatsapp/graph.client.js';
import { InboxService } from './inbox.service.js';

const TOKEN_CONTEXT = 'channel_account.access_token';
const CALL_PERMISSION_TEXT = 'We would like to call you on WhatsApp. Tap below to allow our calls.';

type CallRow = Prisma.CallGetPayload<{
  include: {
    conversation: {
      include: {
        contact: { include: { identities: true } };
        channelAccount: { select: { onBusinessApp: true; ownerUserId: true } };
      };
    };
  };
}>;
const withContact = {
  conversation: {
    include: {
      contact: { include: { identities: true } },
      channelAccount: { select: { onBusinessApp: true, ownerUserId: true } },
    },
  },
} as const;

/**
 * WhatsApp voice calls (Calling API). The staff member's browser is the WebRTC end: it answers the
 * customer's SDP offer (or makes the offer for our calls), and this service relays the SDP to Meta
 * (`POST /{phone_number_id}/calls`). ADR 0018.
 */
@Injectable()
export class CallsService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly graph: GraphClient,
    private readonly inbox: InboxService,
  ) {}

  config(): CallConfig {
    return { iceServers: this.env.WEBRTC_ICE_SERVERS };
  }

  /** Incoming calls this person may answer, plus their own calls still going. */
  async active(actor: StaffActor): Promise<CallView[]> {
    const since = new Date(Date.now() - RING_WINDOW_MS);
    const rows = await this.prisma.db.call.findMany({
      where: {
        organizationId: actor.organizationId,
        OR: [
          {
            direction: 'inbound',
            status: 'ringing',
            createdAt: { gte: since },
            conversation: this.inbox.where(actor, 'conversation.reply'),
          },
          { handledById: actor.userId, status: { in: ['ringing', 'connecting', 'in_progress'] } },
        ],
      },
      include: withContact,
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    return this.views(actor, rows);
  }

  async get(actor: StaffActor, id: string): Promise<CallView> {
    const row = await this.load(actor, id);
    return (await this.views(actor, [row]))[0] as CallView;
  }

  /** Answers an incoming call with the browser's SDP. The first person to answer gets it. */
  async accept(actor: StaffActor, id: string, sdp: string): Promise<CallView> {
    const row = await this.load(actor, id);
    if (!this.inbox.allowed(actor, 'conversation.reply', row.conversation))
      throw Problem.forbidden();
    const claimed = await this.prisma.db.call.updateMany({
      where: { id: row.id, direction: 'inbound', status: 'ringing' },
      data: { status: 'connecting', handledById: actor.userId },
    });
    if (claimed.count === 0)
      throw Problem.conflict(
        row.status === 'ringing' || row.status === 'connecting' || row.status === 'in_progress'
          ? 'Someone else answered this call.'
          : 'This call has ended.',
      );
    const { phoneNumberId, token } = await this.number(row.channelAccountId);
    const session = { sdp_type: 'answer', sdp };
    // Pre-accept sets up the connection first so the start of the call is not clipped (Meta).
    const pre = await this.graph.call('POST', `${phoneNumberId}/calls`, token, {
      messaging_product: 'whatsapp',
      call_id: row.externalId,
      action: 'pre_accept',
      session,
    });
    const acc = pre.ok
      ? await this.graph.call('POST', `${phoneNumberId}/calls`, token, {
          messaging_product: 'whatsapp',
          call_id: row.externalId,
          action: 'accept',
          session,
        })
      : pre;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.call.update({
        where: { id: row.id },
        data: acc.ok
          ? { status: 'in_progress', answeredAt: new Date() }
          : { status: 'failed', error: acc.error.message, endedAt: new Date() },
      });
      if (acc.ok && row.conversation.assigneeId === null) {
        await tx.conversation.update({
          where: { id: row.conversationId },
          data: { assigneeId: actor.userId, version: { increment: 1 } },
        });
        await recordAssignment(tx, {
          organizationId: actor.organizationId,
          conversationId: row.conversationId,
          from: null,
          to: actor.userId,
          by: actor.userId,
          method: 'call',
        });
      }
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: acc.ok ? 'call.answered' : 'call.answer_failed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'conversation',
        entityId: row.conversationId,
        metadata: { callId: row.id, ...(acc.ok ? {} : { error: acc.error.message }) },
      });
    });
    if (!acc.ok) throw Problem.conflict(`WhatsApp did not connect the call: ${acc.error.message}`);
    return this.get(actor, id);
  }

  async reject(actor: StaffActor, id: string): Promise<void> {
    const row = await this.load(actor, id);
    if (!this.inbox.allowed(actor, 'conversation.reply', row.conversation))
      throw Problem.forbidden();
    const claimed = await this.prisma.db.call.updateMany({
      where: { id: row.id, direction: 'inbound', status: 'ringing' },
      data: { status: 'rejected', handledById: actor.userId, endedAt: new Date() },
    });
    if (claimed.count === 0) return;
    const { phoneNumberId, token } = await this.number(row.channelAccountId);
    const res = await this.graph.call('POST', `${phoneNumberId}/calls`, token, {
      messaging_product: 'whatsapp',
      call_id: row.externalId,
      action: 'reject',
    });
    if (!res.ok)
      await this.prisma.db.call.update({
        where: { id: row.id },
        data: { error: res.error.message },
      });
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'call.rejected',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'conversation',
      entityId: row.conversationId,
      metadata: { callId: row.id },
    });
  }

  /** Hangs up. Meta's end-of-call webhook then adds the call, with its length, to the chat. */
  async hangUp(actor: StaffActor, id: string): Promise<void> {
    const row = await this.load(actor, id);
    if (row.handledById !== actor.userId) throw Problem.forbidden();
    if (row.status !== 'ringing' && row.status !== 'connecting' && row.status !== 'in_progress')
      return;
    const now = new Date();
    await this.prisma.db.call.update({
      where: { id: row.id },
      data: row.answeredAt
        ? {
            status: 'completed',
            endedAt: now,
            durationSec: Math.round((now.getTime() - row.answeredAt.getTime()) / 1000),
          }
        : { status: row.direction === 'outbound' ? 'missed' : 'failed', endedAt: now },
    });
    if (!row.externalId) return;
    const { phoneNumberId, token } = await this.number(row.channelAccountId);
    const res = await this.graph.call('POST', `${phoneNumberId}/calls`, token, {
      messaging_product: 'whatsapp',
      call_id: row.externalId,
      action: 'terminate',
    });
    if (!res.ok)
      await this.prisma.db.call.update({
        where: { id: row.id },
        data: { error: res.error.message },
      });
  }

  /**
   * Sends the customer WhatsApp's "allow calls" request. Once they tap Allow, `start` can ring them.
   * Only inside the 24-hour window, and WhatsApp limits how often one customer can be asked.
   */
  async requestPermission(
    actor: StaffActor,
    conversationId: string,
    clientId: string,
  ): Promise<MessageView> {
    const conversation = await this.inbox.load(actor, conversationId);
    if (!conversation.channelAccount.callingEnabled)
      throw Problem.conflict('Calling is switched off for this WhatsApp number.');
    return this.inbox.send(actor, conversationId, clientId, undefined, {
      type: 'interactive',
      content: { kind: 'text', body: CALL_PERMISSION_TEXT },
      payload: () => ({
        type: 'call_permission_request',
        action: { name: 'call_permission_request' },
        body: { text: CALL_PERMISSION_TEXT },
      }),
    });
  }

  /**
   * Calls the customer. WhatsApp only rings them if they allowed calls from us (for example by
   * calling us first with call permission switched on); otherwise Meta's refusal is shown.
   */
  async start(
    actor: StaffActor,
    conversationId: string,
    clientId: string,
    sdp: string,
  ): Promise<CallView> {
    const conversation = await this.inbox.load(actor, conversationId);
    if (!this.inbox.allowed(actor, 'conversation.reply', conversation)) throw Problem.forbidden();
    const existing = await this.prisma.db.call.findFirst({
      where: { id: clientId, conversationId: conversation.id },
    });
    if (existing) return this.get(actor, existing.id);
    const account = conversation.channelAccount;
    if (!account.callingEnabled)
      throw Problem.conflict('Calling is switched off for this WhatsApp number.');
    const wa = conversation.contact.identities.find((i) => i.channel === 'whatsapp');
    if (!wa?.waId && !wa?.bsuid) throw Problem.conflict('This contact has no WhatsApp identity.');
    const { phoneNumberId, token } = await this.number(account.id);
    await this.prisma.db.call.create({
      data: {
        id: clientId,
        organizationId: actor.organizationId,
        channelAccountId: account.id,
        conversationId: conversation.id,
        direction: 'outbound',
        status: 'connecting',
        handledById: actor.userId,
      },
    });
    const res = await this.graph.call<{ calls?: { id?: string }[] }>(
      'POST',
      `${phoneNumberId}/calls`,
      token,
      {
        messaging_product: 'whatsapp',
        ...(wa.waId ? { to: wa.waId } : { recipient: wa.bsuid }),
        action: 'connect',
        session: { sdp_type: 'offer', sdp },
      },
    );
    const externalId = res.ok ? res.data.calls?.[0]?.id : undefined;
    const error = !res.ok
      ? res.error.message
      : externalId
        ? null
        : 'Meta did not return a call id.';
    await this.prisma.db.$transaction(async (tx) => {
      await tx.call.update({
        where: { id: clientId },
        data: externalId
          ? { externalId, status: 'ringing' }
          : { status: 'failed', error, endedAt: new Date() },
      });
      if (!externalId)
        await recordCallMessage(tx, {
          organizationId: actor.organizationId,
          channelAccountId: account.id,
          conversationId: conversation.id,
          externalId: null,
          direction: 'outbound',
          outcome: 'failed',
          durationSec: null,
          sentById: actor.userId,
          at: new Date(),
        });
      if (conversation.assigneeId === null) {
        await tx.conversation.update({
          where: { id: conversation.id },
          data: { assigneeId: actor.userId, version: { increment: 1 } },
        });
        await recordAssignment(tx, {
          organizationId: actor.organizationId,
          conversationId: conversation.id,
          from: null,
          to: actor.userId,
          by: actor.userId,
          method: 'call',
        });
      }
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'call.placed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'conversation',
        entityId: conversation.id,
        metadata: { callId: clientId, ...(error ? { error } : {}) },
      });
    });
    return this.get(actor, clientId);
  }

  // ───────────── Helpers ─────────────

  private async load(actor: StaffActor, id: string): Promise<CallRow> {
    const row = await this.prisma.db.call.findFirst({
      where: {
        id,
        organizationId: actor.organizationId,
        conversation: this.inbox.where(actor, 'conversation.read'),
      },
      include: withContact,
    });
    if (!row) throw Problem.notFound();
    return row;
  }

  private async number(
    channelAccountId: string,
  ): Promise<{ phoneNumberId: string; token: string }> {
    const account = await this.prisma.db.channelAccount.findUniqueOrThrow({
      where: { id: channelAccountId },
    });
    if (!account.enabled || !account.accessTokenEnc || !account.phoneNumberId)
      throw Problem.conflict('This WhatsApp number is paused or not connected.');
    return {
      phoneNumberId: account.phoneNumberId,
      token: this.crypto.decrypt(account.accessTokenEnc, TOKEN_CONTEXT),
    };
  }

  private async views(actor: StaffActor, rows: CallRow[]): Promise<CallView[]> {
    const names = await this.inbox.names(
      actor,
      rows.map((r) => r.handledById),
    );
    return rows.map((r) => {
      const wa = r.conversation.contact.identities.find((i) => i.channel === 'whatsapp');
      const name = r.handledById ? names.get(r.handledById) : undefined;
      return {
        id: r.id,
        conversationId: r.conversationId,
        direction: r.direction,
        status: r.status,
        contact: { displayName: r.conversation.contact.displayName, phone: wa?.phoneE164 ?? null },
        // Only the person on the call needs the SDP.
        remoteSdp:
          r.direction === 'outbound' && r.handledById !== actor.userId ? null : r.remoteSdp,
        handledBy: r.handledById && name !== undefined ? { id: r.handledById, name } : null,
        createdAt: r.createdAt.toISOString(),
        answeredAt: r.answeredAt?.toISOString() ?? null,
        endedAt: r.endedAt?.toISOString() ?? null,
        durationSec: r.durationSec,
        error: r.error,
      };
    });
  }
}
