import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { verifyMetaSignature } from '@flydesk/inbox';
import type {
  ChannelAccountInput,
  ChannelAccountView,
  ChannelCheck,
  MetaAppInput,
  WhatsAppSetupView,
} from '@flydesk/shared';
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
    const [app, accounts, depts] = await Promise.all([
      this.prisma.db.metaApp.findUnique({ where: { organizationId: actor.organizationId } }),
      this.prisma.db.channelAccount.findMany({
        where: { organizationId: actor.organizationId, kind: 'wa_number' },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.db.department.findMany({
        where: { organizationId: actor.organizationId },
        select: { id: true, key: true, name: true },
      }),
    ]);
    const dept = new Map(depts.map((d) => [d.id, { key: d.key, name: d.name }]));
    return {
      app: app ? { appId: app.appId, secretSet: true } : null,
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
          },
        });
      } else {
        await tx.metaApp.create({
          data: {
            organizationId: actor.organizationId,
            appId: input.appId,
            appSecretEnc: secret as Uint8Array<ArrayBuffer>,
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
        metadata: { appId: input.appId, secretChanged: Boolean(input.appSecret) },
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
          where: { id, organizationId: actor.organizationId, kind: 'wa_number' },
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
      where: { id, organizationId: actor.organizationId, kind: 'wa_number' },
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
    await this.prisma.db.$transaction((tx) =>
      this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'integration.whatsapp_checked',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: account.id,
        metadata: { ok: result.ok, failed: steps.filter((s) => !s.ok).map((s) => s.key) },
      }),
    );
    return result;
  }

  async setEnabled(actor: StaffActor, id: string, enabled: boolean): Promise<void> {
    const account = await this.prisma.db.channelAccount.findFirst({
      where: { id, organizationId: actor.organizationId, kind: 'wa_number' },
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
      where: { id, organizationId: actor.organizationId, kind: 'wa_number' },
    });
    if (!account) throw Problem.notFound();
    if (!account.accessTokenEnc || !account.phoneNumberId)
      throw Problem.conflict('Connect this number first.');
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
}
