import { createSign } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import {
  type MeetingLinkView,
  type MeetingProvider,
  type MeetingProvidersView,
  type meetingLinkSchema,
  type meetingProviderSetupSchema,
  scopeFilter,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ENV, type Env } from '../config/env.js';
import { InboxService } from '../inbox/inbox.service.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

type Setup = z.output<typeof meetingProviderSetupSchema>;
type LinkInput = z.output<typeof meetingLinkSchema>;

interface ZoomSettings {
  accountId: string;
  clientId: string;
  hostUser: string;
  perConsultant: boolean;
}
interface GoogleSettings {
  clientEmail: string;
  privateKeyId: string | null;
  hostEmail: string;
  perConsultant: boolean;
  openAccess: boolean;
}

const SECRET_CONTEXT = (provider: MeetingProvider) => `meeting_provider.${provider}`;
const MEET_SCOPE = 'https://www.googleapis.com/auth/meetings.space.created';
/** Google's documented audience for service-account token requests. */
const GOOGLE_AUDIENCE = 'https://oauth2.googleapis.com/token';
const TIMEOUT = 15_000;

class ProviderError extends Error {}

/** Turns a provider's error answer into a short sentence for the person who set it up. */
async function reason(res: Response, who: string): Promise<string> {
  let detail = '';
  try {
    const body = (await res.json()) as Record<string, unknown>;
    const err = body.error;
    detail =
      (typeof body.reason === 'string' && body.reason) ||
      (typeof body.message === 'string' && body.message) ||
      (typeof body.error_description === 'string' && body.error_description) ||
      (err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message
        : typeof err === 'string'
          ? err
          : '');
  } catch {
    /* not JSON */
  }
  return `${who} answered ${String(res.status)}${detail ? `: ${detail.slice(0, 300)}` : ''}`;
}

/**
 * Makes Zoom and Google Meet links with each business's own account (ADR 0046,
 * docs/integrations/meeting-links.md). Secrets are encrypted; tokens live only in memory.
 */
@Injectable()
export class MeetingLinksService {
  private readonly tokens = new Map<string, { token: string; until: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly inbox: InboxService,
    private readonly crypto: FieldCrypto,
    @Inject(ENV) private readonly env: Env,
  ) {}

  // ───────────── Setup ─────────────

  async view(actor: StaffActor): Promise<MeetingProvidersView> {
    if (!scopeFilter(actor, 'conversation.reply')) throw Problem.forbidden();
    const rows = await this.prisma.db.meetingProvider.findMany({
      where: { organizationId: actor.organizationId },
    });
    const zoom = rows.find((r) => r.provider === 'zoom');
    const google = rows.find((r) => r.provider === 'google_meet');
    const z = zoom ? (zoom.settings as unknown as ZoomSettings) : null;
    const g = google ? (google.settings as unknown as GoogleSettings) : null;
    return {
      zoom:
        zoom && z
          ? {
              accountId: z.accountId,
              clientId: z.clientId,
              hostUser: z.hostUser,
              perConsultant: z.perConsultant,
              updatedAt: zoom.updatedAt.toISOString(),
            }
          : null,
      googleMeet:
        google && g
          ? {
              clientEmail: g.clientEmail,
              hostEmail: g.hostEmail,
              perConsultant: g.perConsultant,
              openAccess: g.openAccess,
              updatedAt: google.updatedAt.toISOString(),
            }
          : null,
      can: { edit: Boolean(scopeFilter(actor, 'integration.manage')) },
    };
  }

  /** Saves a provider after checking the credentials work (a token is fetched). */
  async save(actor: StaffActor, input: Setup): Promise<MeetingProvidersView> {
    if (!scopeFilter(actor, 'integration.manage')) throw Problem.forbidden();
    const existing = await this.prisma.db.meetingProvider.findUnique({
      where: {
        organizationId_provider: { organizationId: actor.organizationId, provider: input.provider },
      },
    });
    const savedSecret = existing
      ? this.crypto.decrypt(existing.secretEnc, SECRET_CONTEXT(input.provider))
      : null;

    let settings: ZoomSettings | GoogleSettings;
    let secret: string;
    if (input.provider === 'zoom') {
      secret = input.clientSecret || savedSecret || '';
      if (!secret)
        throw Problem.validation([{ path: 'clientSecret', message: 'Enter the client secret.' }]);
      settings = {
        accountId: input.accountId,
        clientId: input.clientId,
        hostUser: input.hostUser,
        perConsultant: input.perConsultant,
      };
      try {
        await this.zoomToken(settings, secret, true);
      } catch (e) {
        throw Problem.validation([{ path: 'clientSecret', message: this.message(e) }]);
      }
    } else {
      let clientEmail: string;
      let privateKeyId: string | null;
      if (input.serviceAccountKey) {
        const key = this.parseKey(input.serviceAccountKey);
        secret = key.privateKey;
        clientEmail = key.clientEmail;
        privateKeyId = key.privateKeyId;
      } else if (existing && savedSecret) {
        const prev = existing.settings as unknown as GoogleSettings;
        secret = savedSecret;
        clientEmail = prev.clientEmail;
        privateKeyId = prev.privateKeyId;
      } else {
        throw Problem.validation([
          { path: 'serviceAccountKey', message: 'Paste the service account key file.' },
        ]);
      }
      settings = {
        clientEmail,
        privateKeyId,
        hostEmail: input.hostEmail,
        perConsultant: input.perConsultant,
        openAccess: input.openAccess,
      };
      try {
        await this.googleToken(settings, secret, input.hostEmail, true);
      } catch (e) {
        throw Problem.validation([{ path: 'hostEmail', message: this.message(e) }]);
      }
    }

    const data = {
      settings: settings as unknown as Prisma.InputJsonValue,
      secretEnc: this.crypto.encrypt(secret, SECRET_CONTEXT(input.provider)),
      updatedBy: actor.userId,
    };
    await this.prisma.db.$transaction(async (tx) => {
      await tx.meetingProvider.upsert({
        where: {
          organizationId_provider: {
            organizationId: actor.organizationId,
            provider: input.provider,
          },
        },
        create: { organizationId: actor.organizationId, provider: input.provider, ...data },
        update: data,
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'meeting_provider.saved',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'meeting_provider',
        entityId: actor.organizationId,
        diff: {
          provider: input.provider,
          from: (existing?.settings ?? null) as Prisma.InputJsonValue | null,
          to: settings as unknown as Prisma.InputJsonValue,
          secretChanged: secret !== savedSecret,
        },
      });
    });
    this.forget();
    return this.view(actor);
  }

  async remove(actor: StaffActor, provider: MeetingProvider): Promise<void> {
    if (!scopeFilter(actor, 'integration.manage')) throw Problem.forbidden();
    await this.prisma.db.$transaction(async (tx) => {
      const { count } = await tx.meetingProvider.deleteMany({
        where: { organizationId: actor.organizationId, provider },
      });
      if (!count) throw Problem.notFound();
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'meeting_provider.removed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'meeting_provider',
        entityId: actor.organizationId,
        diff: { provider },
      });
    });
    this.forget();
  }

  // ───────────── Making a link ─────────────

  async create(actor: StaffActor, input: LinkInput): Promise<MeetingLinkView> {
    const chat = await this.inbox.load(actor, input.conversationId);
    if (!this.inbox.allowed(actor, 'conversation.reply', chat)) throw Problem.forbidden();
    const row = await this.prisma.db.meetingProvider.findUnique({
      where: {
        organizationId_provider: { organizationId: actor.organizationId, provider: input.provider },
      },
    });
    if (!row)
      throw Problem.notConfigured(
        input.provider === 'zoom'
          ? 'Zoom is not connected. A manager can connect it in Settings.'
          : 'Google Meet is not connected. A manager can connect it in Settings.',
      );
    const secret = this.crypto.decrypt(row.secretEnc, SECRET_CONTEXT(input.provider));
    const startsAt = new Date(input.startsAt);
    const consultantId = chat.assigneeId ?? actor.userId;
    const consultant = await this.prisma.db.user.findUnique({
      where: { id: consultantId },
      select: { email: true },
    });
    const topic = `Meeting with ${chat.contact.displayName}`.slice(0, 200);

    let joinUrl: string;
    let host: string;
    let sharedHost = true;
    try {
      if (input.provider === 'zoom') {
        const s = row.settings as unknown as ZoomSettings;
        host = (s.perConsultant && consultant?.email?.toLowerCase()) || s.hostUser;
        sharedHost = host === s.hostUser;
        joinUrl = await this.zoomMeeting(s, secret, host, {
          topic,
          startsAt,
          durationMin: input.durationMin,
          timeZone: input.customerTimeZone,
        });
      } else {
        const s = row.settings as unknown as GoogleSettings;
        host = (s.perConsultant && consultant?.email?.toLowerCase()) || s.hostEmail;
        joinUrl = await this.meetSpace(s, secret, host);
      }
    } catch (e) {
      throw new Problem('internal', 502, this.message(e));
    }

    // Meetings of this kind that overlap this one under the same host (Zoom: one at a time).
    const end = new Date(startsAt.getTime() + input.durationMin * 60_000);
    const overlapping =
      input.provider === 'zoom'
        ? await this.overlaps(
            actor.organizationId,
            startsAt,
            end,
            sharedHost,
            consultantId,
            input.appointmentId,
          )
        : 0;

    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'appointment.link_created',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'conversation',
      entityId: chat.id,
      diff: { provider: input.provider, host, startsAt: startsAt.toISOString() },
    });
    return { joinUrl, host, overlapping };
  }

  /**
   * Scheduled Zoom appointments overlapping [start, end). With a shared host every Zoom meeting
   * counts; with the consultant as host only their own.
   */
  private async overlaps(
    organizationId: string,
    start: Date,
    end: Date,
    sharedHost: boolean,
    consultantId: string,
    except: string | undefined,
  ): Promise<number> {
    const rows = await this.prisma.db.appointment.findMany({
      where: {
        organizationId,
        kind: 'zoom',
        status: 'scheduled',
        // No appointment is longer than 8 hours (durationMin max 480).
        startsAt: { lt: end, gt: new Date(start.getTime() - 8 * 3600_000) },
        ...(sharedHost ? {} : { ownerId: consultantId }),
        ...(except ? { id: { not: except } } : {}),
      },
      select: { startsAt: true, durationMin: true },
    });
    return rows.filter((r) => r.startsAt.getTime() + r.durationMin * 60_000 > start.getTime())
      .length;
  }

  // ───────────── Zoom ─────────────

  private async zoomToken(s: ZoomSettings, secret: string, fresh = false): Promise<string> {
    const key = `zoom:${s.accountId}:${s.clientId}`;
    const cached = this.tokens.get(key);
    if (!fresh && cached && cached.until > Date.now()) return cached.token;
    let res: Response;
    try {
      res = await fetch(this.env.ZOOM_OAUTH_URL, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${s.clientId}:${secret}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ grant_type: 'account_credentials', account_id: s.accountId }),
        signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch {
      throw new ProviderError('Could not reach Zoom. Try again shortly.');
    }
    if (!res.ok) throw new ProviderError(await reason(res, 'Zoom'));
    const body = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== 'string')
      throw new ProviderError('Zoom did not return a token.');
    const ttl = typeof body.expires_in === 'number' ? body.expires_in : 3600;
    this.tokens.set(key, { token: body.access_token, until: Date.now() + (ttl - 60) * 1000 });
    return body.access_token;
  }

  private async zoomMeeting(
    s: ZoomSettings,
    secret: string,
    host: string,
    m: { topic: string; startsAt: Date; durationMin: number; timeZone: string },
  ): Promise<string> {
    const token = await this.zoomToken(s, secret);
    const base = this.env.ZOOM_API_BASE_URL.replace(/\/$/, '');
    let res: Response;
    try {
      res = await fetch(`${base}/users/${encodeURIComponent(host)}/meetings`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: m.topic,
          type: 2,
          // UTC with seconds: Zoom ignores a start time without seconds.
          start_time: m.startsAt.toISOString().replace(/\.\d{3}Z$/, 'Z'),
          duration: m.durationMin,
          timezone: m.timeZone,
        }),
        signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch {
      throw new ProviderError('Could not reach Zoom. Try again shortly.');
    }
    if (!res.ok) throw new ProviderError(await reason(res, 'Zoom'));
    const body = (await res.json()) as { join_url?: unknown };
    return this.httpsLink(body.join_url, 'Zoom');
  }

  // ───────────── Google Meet ─────────────

  private parseKey(text: string): {
    clientEmail: string;
    privateKey: string;
    privateKeyId: string | null;
  } {
    const bad = () =>
      Problem.validation([
        {
          path: 'serviceAccountKey',
          message: 'Paste the whole JSON key file of a Google Cloud service account.',
        },
      ]);
    let key: Record<string, unknown>;
    try {
      key = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw bad();
    }
    if (
      key.type !== 'service_account' ||
      typeof key.client_email !== 'string' ||
      typeof key.private_key !== 'string' ||
      !key.private_key.includes('PRIVATE KEY')
    )
      throw bad();
    return {
      clientEmail: key.client_email,
      privateKey: key.private_key,
      privateKeyId: typeof key.private_key_id === 'string' ? key.private_key_id : null,
    };
  }

  private async googleToken(
    s: GoogleSettings,
    privateKey: string,
    subject: string,
    fresh = false,
  ): Promise<string> {
    const key = `google:${s.clientEmail}:${subject}`;
    const cached = this.tokens.get(key);
    if (!fresh && cached && cached.until > Date.now()) return cached.token;
    const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const iat = Math.floor(Date.now() / 1000);
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT', ...(s.privateKeyId ? { kid: s.privateKeyId } : {}) })}.${b64(
      {
        iss: s.clientEmail,
        sub: subject,
        scope: MEET_SCOPE,
        aud: GOOGLE_AUDIENCE,
        iat,
        exp: iat + 3600,
      },
    )}`;
    let signature: string;
    try {
      signature = createSign('RSA-SHA256').update(unsigned).sign(privateKey, 'base64url');
    } catch {
      throw new ProviderError('The service account key could not be read.');
    }
    let res: Response;
    try {
      res = await fetch(this.env.GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: `${unsigned}.${signature}`,
        }),
        signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch {
      throw new ProviderError('Could not reach Google. Try again shortly.');
    }
    if (!res.ok) throw new ProviderError(await reason(res, 'Google'));
    const body = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== 'string')
      throw new ProviderError('Google did not return a token.');
    const ttl = typeof body.expires_in === 'number' ? body.expires_in : 3600;
    this.tokens.set(key, { token: body.access_token, until: Date.now() + (ttl - 60) * 1000 });
    return body.access_token;
  }

  private async meetSpace(s: GoogleSettings, privateKey: string, host: string): Promise<string> {
    const token = await this.googleToken(s, privateKey, host);
    const base = this.env.GOOGLE_MEET_BASE_URL.replace(/\/$/, '');
    let res: Response;
    try {
      res = await fetch(`${base}/spaces`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: { accessType: s.openAccess ? 'OPEN' : 'TRUSTED' } }),
        signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch {
      throw new ProviderError('Could not reach Google. Try again shortly.');
    }
    if (!res.ok) throw new ProviderError(await reason(res, 'Google'));
    const body = (await res.json()) as { meetingUri?: unknown };
    return this.httpsLink(body.meetingUri, 'Google');
  }

  // ───────────── Helpers ─────────────

  private httpsLink(v: unknown, who: string): string {
    if (typeof v !== 'string' || !/^https:\/\/\S+$/.test(v) || v.length > 500)
      throw new ProviderError(`${who} did not return a meeting link.`);
    return v;
  }

  private message(e: unknown): string {
    if (e instanceof ProviderError) return e.message;
    throw e;
  }

  /** Drops cached tokens after a change; they are keyed by account, so all are cleared. */
  private forget(): void {
    this.tokens.clear();
  }
}
