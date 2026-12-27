import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { type ChannelAccount, recordAssignment } from '@flydesk/db';
import { verifyMetaSignature } from '@flydesk/inbox';
import type {
  BusinessAppStatus,
  ChannelAccountInput,
  ChannelAccountView,
  ChannelCheck,
  LinkBusinessAppInput,
  MetaAppInput,
  MyWhatsAppConnectInput,
  MyWhatsAppNumber,
  MyWhatsAppStatus,
  MyWhatsAppView,
  TeamWhatsAppRow,
  WhatsAppSetupView,
} from '@flydesk/shared';
import { scopeFilter } from '@flydesk/shared';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ENV, type Env } from '../config/env.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GraphClient } from './graph.client.js';

const SECRET_CONTEXT = 'meta_app.app_secret';
const VERIFY_CONTEXT = 'meta_app.verify_token';
const TOKEN_CONTEXT = 'channel_account.access_token';
const CACHE_MS = 60_000;
/** Contacts and history can be asked for once each, within 24 hours of linking (Meta, ADR 0034). */
const SYNC_WINDOW_MS = 24 * 60 * 60 * 1000;
/** The Founder level: never given chats or numbers (ADR 0015). */
const FOUNDER_LEVEL = 0;

interface AppKeys {
  appId: string;
  secret: string;
  verifyToken: string;
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * WhatsApp connection (ADR 0016): our Meta app's keys, the connected numbers, and the webhook
 * intake. Secrets are stored encrypted and never returned, except the verify token, which the
 * Founder must paste into Meta.
 */
@Injectable()
export class WhatsAppService {
  private cache: { at: number; keys: AppKeys[] } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly graph: GraphClient,
    @Inject(ENV) private readonly env: Env,
  ) {}

  // ───────────── Webhook intake ─────────────

  private async keys(): Promise<AppKeys[]> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.keys;
    const apps = await this.prisma.db.metaApp.findMany();
    const keys = apps.map((a) => ({
      appId: a.appId,
      secret: this.crypto.decrypt(a.appSecretEnc, SECRET_CONTEXT),
      verifyToken: this.crypto.decrypt(a.verifyTokenEnc, VERIFY_CONTEXT),
    }));
    this.cache = { at: Date.now(), keys };
    return keys;
  }

  /** Meta's callback check: echo the challenge only when the verify token is ours. */
  async verifySubscription(mode: unknown, token: unknown, challenge: unknown): Promise<string> {
    if (mode !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string')
      throw Problem.forbidden();
    const keys = await this.keys();
    if (!keys.some((k) => sameText(k.verifyToken, token))) throw Problem.forbidden();
    return challenge;
  }

  /**
   * Stores a signed webhook and queues it for processing, in one transaction, then returns so
   * Meta gets its 200 quickly. Processing happens in the worker.
   */
  async receive(raw: Buffer, signature: string | undefined): Promise<void> {
    const keys = await this.keys();
    if (!keys.length) throw Problem.notConfigured('WhatsApp is not connected yet.');
    if (!keys.some((k) => verifyMetaSignature(raw, signature, k.secret)))
      throw Problem.unauthenticated('Signature does not match.');
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      throw Problem.validation([{ path: 'body', message: 'Not JSON.' }]);
    }
    await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.webhookInbox.create({
        data: { provider: 'meta', payload: payload as never },
      });
      await tx.outboxEvent.create({
        data: { topic: 'webhook.meta', payload: { inboxId: row.id } },
      });
    });
  }

  // ───────────── Setup (Founder) ─────────────

  private callbackUrl(): string {
    const base = (this.env.WEBHOOK_BASE_URL ?? this.env.STAFF_ORIGIN).replace(/\/$/, '');
    return `${base}/api/v1/webhooks/meta`;
  }

  async view(actor: StaffActor): Promise<WhatsAppSetupView> {
    const [app, accounts, depts, staff] = await Promise.all([
      this.prisma.db.metaApp.findUnique({ where: { organizationId: actor.organizationId } }),
      this.prisma.db.channelAccount.findMany({
        where: { organizationId: actor.organizationId, kind: 'wa_number', linkMethod: 'meta' },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.db.department.findMany({
        where: { organizationId: actor.organizationId },
        select: { id: true, key: true, name: true },
      }),
      this.prisma.db.user.findMany({
        where: {
          organizationId: actor.organizationId,
          status: 'active',
          deletedAt: null,
          roles: { none: { role: { level: FOUNDER_LEVEL } } },
        },
        select: { id: true, displayName: true },
        orderBy: { displayName: 'asc' },
        take: 500,
      }),
    ]);
    const dept = new Map(depts.map((d) => [d.id, { key: d.key, name: d.name }]));
    const ownerIds = accounts.flatMap((a) => (a.ownerUserId ? [a.ownerUserId] : []));
    const owners = new Map(
      (ownerIds.length
        ? await this.prisma.db.user.findMany({
            where: { id: { in: ownerIds } },
            select: { id: true, displayName: true },
          })
        : []
      ).map((u) => [u.id, u.displayName]),
    );
    return {
      app: app ? { appId: app.appId, secretSet: true, signupConfigId: app.signupConfigId } : null,
      staff: staff.map((u) => ({ id: u.id, name: u.displayName })),
      graphVersion: this.env.META_GRAPH_VERSION,
      callbackUrl: this.callbackUrl(),
      verifyToken: app ? this.crypto.decrypt(app.verifyTokenEnc, VERIFY_CONTEXT) : null,
      departments: depts.map((d) => ({ key: d.key, name: d.name })),
      accounts: accounts.map((a): ChannelAccountView => ({
        id: a.id,
        name: a.name,
        wabaId: a.wabaId,
        phoneNumberId: a.phoneNumberId,
        displayPhone: a.displayPhone,
        department: a.departmentId ? (dept.get(a.departmentId) ?? null) : null,
        enabled: a.enabled,
        callingEnabled: a.callingEnabled,
        tokenSet: Boolean(a.accessTokenEnc),
        lastWebhookAt: a.lastWebhookAt?.toISOString() ?? null,
        businessApp: a.onBusinessApp ? businessAppStatus(a, owners) : null,
      })),
    };
  }

  async saveApp(actor: StaffActor, input: MetaAppInput): Promise<void> {
    const existing = await this.prisma.db.metaApp.findUnique({
      where: { organizationId: actor.organizationId },
    });
    if (!existing && !input.appSecret)
      throw Problem.validation([{ path: 'appSecret', message: 'Paste the App Secret.' }]);
    await this.prisma.db.$transaction(async (tx) => {
      const secret = input.appSecret
        ? new Uint8Array(this.crypto.encrypt(input.appSecret, SECRET_CONTEXT))
        : undefined;
      if (existing) {
        await tx.metaApp.update({
          where: { id: existing.id },
          data: {
            appId: input.appId,
            updatedBy: actor.userId,
            ...(secret ? { appSecretEnc: secret } : {}),
            ...(input.signupConfigId !== undefined
              ? { signupConfigId: input.signupConfigId || null }
              : {}),
          },
        });
      } else {
        await tx.metaApp.create({
          data: {
            organizationId: actor.organizationId,
            appId: input.appId,
            appSecretEnc: secret as Uint8Array<ArrayBuffer>,
            signupConfigId: input.signupConfigId || null,
            verifyTokenEnc: this.crypto.encrypt(
              randomBytes(24).toString('base64url'),
              VERIFY_CONTEXT,
            ),
            updatedBy: actor.userId,
          },
        });
      }
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'integration.meta_app_saved',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'meta_app',
        entityId: existing?.id ?? null,
        metadata: {
          appId: input.appId,
          secretChanged: Boolean(input.appSecret),
          signupConfigId: input.signupConfigId ?? null,
        },
      });
    });
    this.cache = null;
  }

  private async departmentId(actor: StaffActor, key: string | undefined): Promise<string | null> {
    if (!key) return null;
    const d = await this.prisma.db.department.findFirst({
      where: { organizationId: actor.organizationId, key },
      select: { id: true },
    });
    if (!d) throw Problem.validation([{ path: 'departmentKey', message: 'Unknown department.' }]);
    return d.id;
  }

  async saveAccount(
    actor: StaffActor,
    id: string | null,
    input: ChannelAccountInput,
  ): Promise<{ id: string; check: ChannelCheck }> {
    const existing = id
      ? await this.prisma.db.channelAccount.findFirst({
          where: {
            id,
            organizationId: actor.organizationId,
            kind: 'wa_number',
            linkMethod: 'meta',
          },
        })
      : null;
    if (id && !existing) throw Problem.notFound();
    if (!existing && !input.accessToken)
      throw Problem.validation([{ path: 'accessToken', message: 'Paste the access token.' }]);
    const clash = await this.prisma.db.channelAccount.findUnique({
      where: { phoneNumberId: input.phoneNumberId },
    });
    if (clash && clash.id !== existing?.id)
      throw Problem.validation([
        { path: 'phoneNumberId', message: 'This number is already connected.' },
      ]);
    const departmentId = await this.departmentId(actor, input.departmentKey);
    const token = input.accessToken
      ? new Uint8Array(this.crypto.encrypt(input.accessToken, TOKEN_CONTEXT))
      : undefined;
    const saved = await this.prisma.db.$transaction(async (tx) => {
      const row = existing
        ? await tx.channelAccount.update({
            where: { id: existing.id },
            data: {
              name: input.name,
              wabaId: input.wabaId,
              phoneNumberId: input.phoneNumberId,
              departmentId,
              ...(token ? { accessTokenEnc: token } : {}),
            },
          })
        : await tx.channelAccount.create({
            data: {
              organizationId: actor.organizationId,
              branchId: actor.branchId,
              kind: 'wa_number',
              name: input.name,
              wabaId: input.wabaId,
              phoneNumberId: input.phoneNumberId,
              departmentId,
              accessTokenEnc: token ?? null,
              createdBy: actor.userId,
            },
          });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: existing
          ? 'integration.whatsapp_number_updated'
          : 'integration.whatsapp_number_added',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: row.id,
        metadata: {
          phoneNumberId: input.phoneNumberId,
          wabaId: input.wabaId,
          tokenChanged: Boolean(token),
        },
      });
      return row;
    });
    return { id: saved.id, check: await this.check(actor, saved.id) };
  }

  /**
   * Checks the number with Meta and subscribes our app to its WhatsApp Business Account. Other
   * apps already subscribed (e.g. Respond.io) are left as they are.
   */
  async check(actor: StaffActor, id: string): Promise<ChannelCheck> {
    const account = await this.prisma.db.channelAccount.findFirst({
      where: {
        id,
        organizationId: actor.organizationId,
        kind: 'wa_number',
        linkMethod: 'meta',
      },
    });
    if (!account?.phoneNumberId || !account.wabaId) throw Problem.notFound();
    if (!account.accessTokenEnc) throw Problem.notConfigured('Paste the access token first.');
    const app = await this.prisma.db.metaApp.findUnique({
      where: { organizationId: actor.organizationId },
    });
    const token = this.crypto.decrypt(account.accessTokenEnc, TOKEN_CONTEXT);
    const steps: ChannelCheck['steps'] = [];

    const number = await this.graph.call<{ display_phone_number?: string; verified_name?: string }>(
      'GET',
      account.phoneNumberId,
      token,
    );
    if (!number.ok) {
      const tokenBad = number.error.status === 401 || number.error.code === 190;
      steps.push({
        key: tokenBad ? 'token' : 'number',
        ok: false,
        detail: number.error.message,
      });
    } else {
      steps.push({ key: 'token', ok: true, detail: 'Meta accepted the access token.' });
      steps.push({
        key: 'number',
        ok: true,
        detail: [number.data.display_phone_number, number.data.verified_name]
          .filter(Boolean)
          .join(' · '),
      });
      if (number.data.display_phone_number)
        await this.prisma.db.channelAccount.update({
          where: { id: account.id },
          data: { displayPhone: number.data.display_phone_number },
        });

      const sub = await this.graph.call<{ success?: boolean }>(
        'POST',
        `${account.wabaId}/subscribed_apps`,
        token,
      );
      const list = sub.ok
        ? await this.graph.call<{
            data?: { whatsapp_business_api_data?: { id?: string; name?: string } }[];
          }>('GET', `${account.wabaId}/subscribed_apps`, token)
        : null;
      const ours = list?.ok
        ? (list.data.data ?? []).some((a) => a.whatsapp_business_api_data?.id === app?.appId)
        : false;
      steps.push({
        key: 'subscription',
        ok: sub.ok && ours,
        detail: !sub.ok
          ? sub.error.message
          : ours
            ? 'The CRM now receives this number’s messages.'
            : app
              ? 'Meta did not list the CRM app. Check the App ID and that the token belongs to this app.'
              : 'Save the App ID and App Secret first.',
      });
    }
    const result: ChannelCheck = { ok: steps.length === 3 && steps.every((s) => s.ok), steps };
    await this.prisma.db.$transaction(async (tx) => {
      await tx.channelAccount.update({
        where: { id: account.id },
        data: {
          lastCheckAt: new Date(),
          lastCheckOk: result.ok,
          lastCheckError: steps.find((s) => !s.ok)?.detail.slice(0, 500) ?? null,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'integration.whatsapp_checked',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: account.id,
        metadata: { ok: result.ok, failed: steps.filter((s) => !s.ok).map((s) => s.key) },
      });
    });
    return result;
  }

  async setEnabled(actor: StaffActor, id: string, enabled: boolean): Promise<void> {
    const account = await this.prisma.db.channelAccount.findFirst({
      where: {
        id,
        organizationId: actor.organizationId,
        kind: 'wa_number',
        linkMethod: 'meta',
      },
    });
    if (!account) throw Problem.notFound();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.channelAccount.update({ where: { id }, data: { enabled } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: enabled
          ? 'integration.whatsapp_number_enabled'
          : 'integration.whatsapp_number_paused',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: id,
      });
    });
  }

  /**
   * Switches WhatsApp calling on or off for a number in Meta (`POST /{phone_number_id}/settings`).
   * Switching on also lets customers who call us give call-back permission automatically. Meta's
   * refusal (for example a messaging limit below 2,000) is shown as it is.
   */
  async setCalling(actor: StaffActor, id: string, enabled: boolean): Promise<void> {
    const account = await this.prisma.db.channelAccount.findFirst({
      where: {
        id,
        organizationId: actor.organizationId,
        kind: 'wa_number',
        linkMethod: 'meta',
      },
    });
    if (!account) throw Problem.notFound();
    if (!account.accessTokenEnc || !account.phoneNumberId)
      throw Problem.conflict('Connect this number first.');
    if (account.onBusinessApp && enabled)
      throw Problem.conflict(
        'Calls on this number happen in the WhatsApp Business app on the consultant’s phone.',
      );
    const token = this.crypto.decrypt(account.accessTokenEnc, TOKEN_CONTEXT);
    const res = await this.graph.call('POST', `${account.phoneNumberId}/settings`, token, {
      calling: enabled
        ? {
            status: 'ENABLED',
            call_icon_visibility: 'DEFAULT',
            callback_permission_status: 'ENABLED',
          }
        : { status: 'DISABLED' },
    });
    if (!res.ok)
      throw Problem.conflict(`Meta did not change the calling setting: ${res.error.message}`);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.channelAccount.update({ where: { id }, data: { callingEnabled: enabled } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: enabled ? 'integration.whatsapp_calling_on' : 'integration.whatsapp_calling_off',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: id,
      });
    });
  }

  // ───────────── WhatsApp Business app numbers (ADR 0034) ─────────────

  private async owner(actor: StaffActor, userId: string): Promise<{ id: string }> {
    const user = await this.prisma.db.user.findFirst({
      where: {
        id: userId,
        organizationId: actor.organizationId,
        status: 'active',
        deletedAt: null,
        roles: { none: { role: { level: FOUNDER_LEVEL } } },
      },
      select: { id: true },
    });
    if (!user)
      throw Problem.validation([{ path: 'ownerUserId', message: 'Pick an active colleague.' }]);
    return user;
  }

  /**
   * Links a consultant's WhatsApp Business app number after Embedded Signup (Meta "onboarding
   * WhatsApp Business app users", read 2026-11-28): swap the code for the business token, check
   * the number is on the phone app, subscribe our app to its account, save it (token encrypted),
   * then ask Meta once for the phone's contacts and its last 180 days of chats. The number is NOT
   * registered again: it already is. Its chats are read-only in the CRM.
   */
  async linkBusinessApp(
    actor: StaffActor,
    input: LinkBusinessAppInput,
    opts: { self?: boolean } = {},
  ): Promise<{ id: string; check: ChannelCheck }> {
    const app = await this.prisma.db.metaApp.findUnique({
      where: { organizationId: actor.organizationId },
    });
    if (!app?.signupConfigId)
      throw Problem.notConfigured(
        opts.self
          ? 'WhatsApp connection is not set up yet. Ask an administrator to finish the WhatsApp settings.'
          : 'Save the Embedded Signup configuration id first.',
      );
    const owner = await this.owner(actor, input.ownerUserId);
    const clash = await this.prisma.db.channelAccount.findUnique({
      where: { phoneNumberId: input.phoneNumberId },
    });
    if (clash && (!clash.onBusinessApp || clash.organizationId !== actor.organizationId))
      throw Problem.conflict('This number is already connected in the CRM as an API number.');
    // A consultant connects only their own number: a number another colleague holds stays theirs
    // until an administrator gives it to someone else (ADR 0062).
    if (opts.self && clash?.ownerUserId && clash.ownerUserId !== actor.userId)
      throw Problem.conflict(
        'This WhatsApp number is connected to a colleague. Ask an administrator to move it.',
      );

    const exchanged = await this.graph.exchangeCode(
      app.appId,
      this.crypto.decrypt(app.appSecretEnc, SECRET_CONTEXT),
      input.code,
    );
    if (!exchanged.ok)
      throw Problem.conflict(
        `Meta did not accept the sign-up (it is valid for 30 seconds, try again): ${exchanged.error.message}`,
      );
    const token = exchanged.data.accessToken;
    const number = await this.graph.call<{
      display_phone_number?: string;
      verified_name?: string;
      is_on_biz_app?: boolean;
      platform_type?: string;
    }>(
      'GET',
      `${input.phoneNumberId}?fields=display_phone_number,verified_name,is_on_biz_app,platform_type`,
      token,
    );
    if (!number.ok) throw Problem.conflict(`Meta did not show the number: ${number.error.message}`);
    if (number.data.is_on_biz_app !== true)
      throw Problem.conflict(
        'Meta says this number is not on the WhatsApp Business app. Use “Add number” for API-only numbers.',
      );

    const tokenEnc = new Uint8Array(this.crypto.encrypt(token, TOKEN_CONTEXT));
    const now = new Date();
    const saved = await this.prisma.db.$transaction(async (tx) => {
      const data = {
        name: input.name,
        wabaId: input.wabaId,
        displayPhone: number.data.display_phone_number ?? null,
        accessTokenEnc: tokenEnc,
        onBusinessApp: true,
        ownerUserId: owner.id,
        // New chats always go to the owner; this keeps the "Share new chats" screen truthful.
        autoAssignUserIds: [owner.id],
        enabled: true,
        callingEnabled: false,
        disconnectedAt: null,
        disconnectReason: null,
      };
      const row = clash
        ? await tx.channelAccount.update({
            where: { id: clash.id },
            // Linked again (after a disconnect): Meta allows contacts and history once more.
            data: {
              ...data,
              linkedAt: now,
              contactsSyncAt: null,
              historySyncAt: null,
              historyProgress: null,
              syncError: null,
            },
          })
        : await tx.channelAccount.create({
            data: {
              ...data,
              organizationId: actor.organizationId,
              branchId: actor.branchId,
              kind: 'wa_number',
              phoneNumberId: input.phoneNumberId,
              linkedAt: now,
              createdBy: actor.userId,
            },
          });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: opts.self
          ? 'integration.business_app_self_linked'
          : 'integration.business_app_linked',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: row.id,
        metadata: {
          phoneNumberId: input.phoneNumberId,
          wabaId: input.wabaId,
          ownerUserId: owner.id,
          relinked: Boolean(clash),
          platformType: number.data.platform_type ?? null,
        },
      });
      return row;
    });

    const check = await this.check(actor, saved.id);
    // Within 24 hours or never: ask straight away.
    await this.requestBusinessAppSync(actor, saved.id);
    return { id: saved.id, check };
  }

  /**
   * Asks Meta for the phone's contacts and chat history (`POST /{phone_number_id}/smb_app_data`,
   * sync_type `smb_app_state_sync` then `history`). Each is allowed once, within 24 hours of
   * linking; a request Meta refused can be tried again inside that time.
   */
  async requestBusinessAppSync(actor: StaffActor, id: string): Promise<BusinessAppStatus> {
    const account = await this.prisma.db.channelAccount.findFirst({
      where: { id, organizationId: actor.organizationId, onBusinessApp: true, linkMethod: 'meta' },
    });
    if (!account?.phoneNumberId || !account.accessTokenEnc) throw Problem.notFound();
    if (!canSync(account))
      throw Problem.conflict(
        'Meta only allows this within 24 hours of linking. The consultant has to disconnect and link the number again.',
      );
    const token = this.crypto.decrypt(account.accessTokenEnc, TOKEN_CONTEXT);
    const errors: string[] = [];
    const done: { contactsSyncAt?: Date; historySyncAt?: Date } = {};
    const ids: Record<string, string | null> = {};
    for (const [field, syncType] of [
      ['contactsSyncAt', 'smb_app_state_sync'],
      ['historySyncAt', 'history'],
    ] as const) {
      if (account[field]) continue;
      const res = await this.graph.call<{ request_id?: string }>(
        'POST',
        `${account.phoneNumberId}/smb_app_data`,
        token,
        { messaging_product: 'whatsapp', sync_type: syncType },
      );
      if (res.ok) {
        done[field] = new Date();
        ids[syncType] = res.data.request_id ?? null;
      } else {
        errors.push(
          `${syncType === 'history' ? 'Chat history' : 'Contacts'}: ${res.error.message}`,
        );
      }
    }
    const updated = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.channelAccount.update({
        where: { id: account.id },
        data: {
          ...done,
          ...(errors.length ? { syncError: errors.join(' · ').slice(0, 1000) } : {}),
          ...(!errors.length && (done.contactsSyncAt || done.historySyncAt)
            ? { syncError: null }
            : {}),
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'integration.business_app_sync_requested',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: account.id,
        // Meta's request ids, kept for support tickets.
        metadata: { requestIds: ids, failed: errors.length },
      });
      return row;
    });
    const owners = await this.ownerNames([updated]);
    return businessAppStatus(updated, owners);
  }

  /** Gives a phone-app number (and every chat on it) to another consultant. */
  async setBusinessAppOwner(actor: StaffActor, id: string, userId: string): Promise<void> {
    const account = await this.prisma.db.channelAccount.findFirst({
      where: { id, organizationId: actor.organizationId, onBusinessApp: true },
      include: { qrSession: { select: { wanted: true } } },
    });
    if (!account) throw Problem.notFound();
    // A linked phone is one person's: it has to be unlinked before its chats go to someone else.
    if (account.qrSession && account.qrSession.wanted !== 'off')
      throw Problem.conflict('Unlink this WhatsApp number first.');
    const owner = await this.owner(actor, userId);
    if (account.ownerUserId === owner.id) return;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.channelAccount.update({
        where: { id: account.id },
        data: {
          ownerUserId: owner.id,
          autoAssignUserIds: account.linkMethod === 'qr' ? [] : [owner.id],
        },
      });
      const chats = await tx.conversation.findMany({
        where: { channelAccountId: account.id, NOT: { assigneeId: owner.id } },
        select: { id: true, assigneeId: true },
      });
      for (const c of chats) {
        await tx.conversation.update({
          where: { id: c.id },
          data: { assigneeId: owner.id, version: { increment: 1 } },
        });
        await recordAssignment(tx, {
          organizationId: actor.organizationId,
          conversationId: c.id,
          from: c.assigneeId,
          to: owner.id,
          by: actor.userId,
          method: 'business_app',
        });
      }
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'integration.business_app_owner_changed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: account.id,
        metadata: { from: account.ownerUserId, to: owner.id, chats: chats.length },
      });
    });
  }

  // ───────────── My WhatsApp (ADR 0062) ─────────────

  /** A consultant's own numbers, the sign-up details for Connect, and the main numbers. */
  async mine(actor: StaffActor): Promise<MyWhatsAppView> {
    const [app, own, main] = await Promise.all([
      this.prisma.db.metaApp.findUnique({ where: { organizationId: actor.organizationId } }),
      this.prisma.db.channelAccount.findMany({
        where: {
          organizationId: actor.organizationId,
          kind: 'wa_number',
          onBusinessApp: true,
          linkMethod: 'meta',
          ownerUserId: actor.userId,
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.db.channelAccount.findMany({
        where: {
          organizationId: actor.organizationId,
          kind: 'wa_number',
          onBusinessApp: false,
          enabled: true,
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true, displayPhone: true },
      }),
    ]);
    return {
      signup: app?.signupConfigId
        ? {
            appId: app.appId,
            configId: app.signupConfigId,
            graphVersion: this.env.META_GRAPH_VERSION,
          }
        : null,
      numbers: await this.numberViews(own, actor.userId),
      mainNumbers: main,
    };
  }

  private async numberViews(accounts: ChannelAccount[], holder: string | null) {
    if (!accounts.length) return [];
    const ids = accounts.map((a) => a.id);
    const [chats, unread] = await Promise.all([
      this.prisma.db.conversation.groupBy({
        by: ['channelAccountId'],
        where: { channelAccountId: { in: ids } },
        _count: { _all: true },
        _max: { lastMessageAt: true },
      }),
      this.prisma.db.conversation.groupBy({
        by: ['channelAccountId'],
        where: {
          channelAccountId: { in: ids },
          unreadCount: { gt: 0 },
          ...(holder ? { assigneeId: holder } : {}),
        },
        _count: { _all: true },
      }),
    ]);
    const cm = new Map(chats.map((c) => [c.channelAccountId, c]));
    const um = new Map(unread.map((c) => [c.channelAccountId, c._count._all]));
    return accounts.map((a): MyWhatsAppNumber => {
      const st = myStatus(a);
      return {
        id: a.id,
        name: a.name,
        displayPhone: a.displayPhone,
        status: st.status,
        problem: st.problem,
        linkedAt: a.linkedAt?.toISOString() ?? null,
        historyProgress: a.historyProgress,
        contactsSynced: Boolean(a.contactsSyncAt),
        canSync: canSync(a),
        lastCheckAt: a.lastCheckAt?.toISOString() ?? null,
        lastMessageAt: cm.get(a.id)?._max.lastMessageAt?.toISOString() ?? null,
        chats: cm.get(a.id)?._count._all ?? 0,
        unread: um.get(a.id) ?? 0,
      };
    });
  }

  /**
   * "Connect WhatsApp" by the consultant themselves: Meta's Embedded Signup popup (with the
   * WhatsApp Business app path, "coexistence") gives a code and the number's ids; the number is
   * linked to the person who connected it. Reconnecting the same number links it again.
   */
  async connectMine(
    actor: StaffActor,
    input: MyWhatsAppConnectInput,
  ): Promise<{ id: string; check: ChannelCheck }> {
    // The Founder is never given chats or numbers (ADR 0015).
    if (actor.level === FOUNDER_LEVEL)
      throw Problem.forbidden('The Founder account does not hold WhatsApp numbers.');
    const me = await this.prisma.db.user.findUnique({
      where: { id: actor.userId },
      select: { displayName: true },
    });
    return this.linkBusinessApp(
      actor,
      {
        code: input.code,
        wabaId: input.wabaId,
        phoneNumberId: input.phoneNumberId,
        name: (input.name || `${me?.displayName ?? 'My'} WhatsApp`).slice(0, 80),
        ownerUserId: actor.userId,
      },
      { self: true },
    );
  }

  /** The number when the person may look after it: its owner, or the Founder (integration.manage). */
  private async ownedNumber(actor: StaffActor, id: string): Promise<ChannelAccount> {
    const a = await this.prisma.db.channelAccount.findFirst({
      where: { id, organizationId: actor.organizationId, onBusinessApp: true, linkMethod: 'meta' },
    });
    if (!a) throw Problem.notFound();
    if (a.ownerUserId !== actor.userId && !scopeFilter(actor, 'integration.manage'))
      throw Problem.notFound();
    return a;
  }

  /** Check connection: Meta still knows the number, the token works and our app is subscribed. */
  async checkMine(
    actor: StaffActor,
    id: string,
  ): Promise<{ check: ChannelCheck; number: MyWhatsAppNumber }> {
    const a = await this.ownedNumber(actor, id);
    const check = await this.check(actor, a.id);
    const fresh = await this.prisma.db.channelAccount.findUniqueOrThrow({ where: { id: a.id } });
    const [number] = await this.numberViews([fresh], a.ownerUserId);
    if (!number) throw Problem.notFound();
    return { check, number };
  }

  async syncMine(actor: StaffActor, id: string): Promise<MyWhatsAppNumber> {
    const a = await this.ownedNumber(actor, id);
    await this.requestBusinessAppSync(actor, a.id);
    const fresh = await this.prisma.db.channelAccount.findUniqueOrThrow({ where: { id: a.id } });
    const [number] = await this.numberViews([fresh], a.ownerUserId);
    if (!number) throw Problem.notFound();
    return number;
  }

  /**
   * Every consultant's number for Admins and managers (conversation.assign): connection, chats,
   * chats waiting for an answer and messages in the last 7 days. Managers with a department
   * scope see the numbers of the people in their departments.
   */
  async team(actor: StaffActor): Promise<TeamWhatsAppRow[]> {
    const f = scopeFilter(actor, 'conversation.assign');
    if (!f) throw Problem.forbidden();
    const accounts = await this.prisma.db.channelAccount.findMany({
      where: {
        organizationId: actor.organizationId,
        kind: 'wa_number',
        onBusinessApp: true,
        linkMethod: 'meta',
        ...(f.kind === 'department'
          ? {
              ownerUserId: {
                in: (
                  await this.prisma.db.user.findMany({
                    where: {
                      organizationId: actor.organizationId,
                      departmentId: { in: [...f.departmentIds] },
                    },
                    select: { id: true },
                  })
                ).map((u) => u.id),
              },
            }
          : {}),
      },
      orderBy: { createdAt: 'asc' },
    });
    if (!accounts.length) return [];
    const ids = accounts.map((a) => a.id);
    const since = new Date(Date.now() - 7 * 86_400_000);
    const [views, owners, waiting, traffic] = await Promise.all([
      this.numberViews(accounts, null),
      this.ownerNames(accounts),
      this.prisma.db.conversation.groupBy({
        by: ['channelAccountId'],
        where: { channelAccountId: { in: ids }, status: 'open', lastMessageDir: 'inbound' },
        _count: { _all: true },
      }),
      this.prisma.db.$queryRaw<{ account: string; direction: string; n: bigint }[]>`
        SELECT c.channel_account_id::text AS account, m.direction::text AS direction, count(*) AS n
        FROM messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE c.channel_account_id = ANY(${ids}::uuid[])
          AND m.created_at >= ${since}
          AND m.origin IS DISTINCT FROM 'history'
        GROUP BY 1, 2`,
    ]);
    const wm = new Map(waiting.map((w) => [w.channelAccountId, w._count._all]));
    const count = (id: string, dir: string) =>
      Number(traffic.find((t) => t.account === id && t.direction === dir)?.n ?? 0);
    return accounts.map((a, i) => {
      const v = views[i] as MyWhatsAppNumber;
      const name = a.ownerUserId ? owners.get(a.ownerUserId) : undefined;
      return {
        ...v,
        owner: a.ownerUserId && name ? { id: a.ownerUserId, name } : null,
        awaitingReply: wm.get(a.id) ?? 0,
        sent7d: count(a.id, 'outbound'),
        received7d: count(a.id, 'inbound'),
      };
    });
  }

  private async ownerNames(accounts: ChannelAccount[]): Promise<Map<string, string>> {
    const ids = accounts.flatMap((a) => (a.ownerUserId ? [a.ownerUserId] : []));
    if (!ids.length) return new Map();
    const users = await this.prisma.db.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, displayName: true },
    });
    return new Map(users.map((u) => [u.id, u.displayName]));
  }
}

/** History copying can take hours: shown as "Synchronizing" for up to three days after linking. */
const SYNCING_MS = 3 * 24 * 60 * 60 * 1000;

const DISCONNECT_REASONS: Record<string, string> = {
  PRIMARY_INACTIVITY:
    'WhatsApp disconnected it because the WhatsApp Business app was not opened for about 14 days.',
  COMPANION_INACTIVITY: 'WhatsApp disconnected it after about 30 days without use.',
  ACCOUNT_DISCONNECTED: 'It was disconnected in the WhatsApp Business app.',
  ACCOUNT_OFFBOARDED: 'It was disconnected in the WhatsApp Business app.',
  CHANGE_NUMBER: 'The phone number was changed in the WhatsApp Business app.',
  USER_RE_REGISTERED: 'The number was registered again on a phone.',
  BUSINESS_DOWNGRADE: 'The account was moved back to personal WhatsApp.',
};

/** Connected, Synchronizing, Disconnected or Connection error, in words a consultant reads. */
export function myStatus(
  a: ChannelAccount,
  now = Date.now(),
): { status: MyWhatsAppStatus; problem: string | null } {
  if (a.disconnectedAt)
    return {
      status: 'disconnected',
      problem:
        (a.disconnectReason ? DISCONNECT_REASONS[a.disconnectReason] : undefined) ??
        'WhatsApp disconnected this number. Press Reconnect.',
    };
  if (!a.enabled) return { status: 'disconnected', problem: 'Paused by an administrator.' };
  if (a.lastCheckOk === false)
    return { status: 'error', problem: a.lastCheckError ?? 'Meta did not accept the connection.' };
  if (
    a.linkedAt &&
    now - a.linkedAt.getTime() < SYNCING_MS &&
    a.historySyncAt &&
    (a.historyProgress ?? 0) < 100
  )
    return { status: 'synchronizing', problem: a.syncError };
  return { status: 'connected', problem: a.syncError };
}

function canSync(a: ChannelAccount, now = Date.now()): boolean {
  return Boolean(
    a.linkedAt &&
    now < a.linkedAt.getTime() + SYNC_WINDOW_MS &&
    (!a.contactsSyncAt || !a.historySyncAt),
  );
}

function businessAppStatus(a: ChannelAccount, owners: Map<string, string>): BusinessAppStatus {
  const ownerName = a.ownerUserId ? owners.get(a.ownerUserId) : undefined;
  return {
    owner: a.ownerUserId && ownerName ? { id: a.ownerUserId, name: ownerName } : null,
    linkedAt: a.linkedAt?.toISOString() ?? null,
    contactsSyncAt: a.contactsSyncAt?.toISOString() ?? null,
    historySyncAt: a.historySyncAt?.toISOString() ?? null,
    historyProgress: a.historyProgress,
    syncError: a.syncError,
    disconnectedAt: a.disconnectedAt?.toISOString() ?? null,
    disconnectReason: a.disconnectReason,
    canSync: canSync(a),
  };
}
