import { Injectable } from '@nestjs/common';
import {
  AI_KEY_CONTEXT,
  AI_SETTINGS_KEY,
  aiView,
  appSecretContext,
  authorizeUrl,
  checkMetaPageToken,
  decryptCredentials,
  encryptCredentials,
  exchangeCode,
  findOAuthAccounts,
  isOAuthPlatform,
  loadAiSettings,
  loadOAuthApp,
  type OAuthPlatform,
  OAUTH,
  metaCheckReason,
  metaTokenPages,
  pkcePair,
  SocialApiError,
  type StoredAiSettings,
} from '@flydesk/social';
import {
  type MetaCheckView,
  OAUTH_PLATFORMS,
  scopeFilter,
  type SocialAccountView,
  type socialAiSettingsSchema,
  type SocialAiSettingsView,
  type socialMetaConnectSchema,
  type SocialMetaConnectView,
  type socialMetaPagesSchema,
  type SocialMetaPagesView,
  type socialOAuthAppSchema,
  type SocialSetupView,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SocialDepsService } from './social-deps.service.js';

const STATE_CONTEXT = 'social.oauth_state';
/** Same context as WhatsAppService (ADR 0016). */
const META_APP_SECRET_CONTEXT = 'meta_app.app_secret';
const STATE_TTL_MS = 15 * 60_000;

interface OAuthState {
  o: string;
  u: string;
  p: OAuthPlatform;
  v: string | null;
  e: number;
}

type AccountRow = Awaited<ReturnType<PrismaService['db']['socialAccount']['findFirstOrThrow']>>;

function accountView(a: AccountRow): SocialAccountView {
  const polled = ['youtube', 'x', 'linkedin'].includes(a.platform);
  return {
    id: a.id,
    platform: a.platform,
    externalId: a.externalId,
    name: a.name,
    handle: a.handle,
    pictureUrl: a.pictureUrl,
    enabled: a.enabled,
    receiving: a.enabled && (polled ? Boolean(a.credentialsEnc) : Boolean(a.subscribedAt)),
    tokenExpiresAt: a.tokenExpiresAt?.toISOString() ?? null,
    lastError: a.lastError,
    lastErrorAt: a.lastErrorAt?.toISOString() ?? null,
    connectedAt: a.createdAt.toISOString(),
  };
}

/**
 * Settings > Social media (ADR 0047): connecting accounts (a Meta Page token for Facebook and its
 * Instagram; OAuth for LinkedIn, X and YouTube with the business's own developer apps) and the
 * AI settings. Admins, Owners and Social Media Managers (`social_account.manage`).
 */
@Injectable()
export class SocialSetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly social: SocialDepsService,
  ) {}

  private manager(actor: StaffActor): void {
    if (!scopeFilter(actor, 'social_account.manage')) throw Problem.forbidden();
  }

  redirectUrl(platform: OAuthPlatform): string {
    return `${this.social.staffOrigin}/api/v1/social/oauth/${platform}/callback`;
  }

  async view(actor: StaffActor): Promise<SocialSetupView> {
    const org = actor.organizationId;
    const [accounts, apps, ai] = await Promise.all([
      this.prisma.db.socialAccount.findMany({
        where: { organizationId: org },
        orderBy: [{ platform: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.db.socialOAuthApp.findMany({ where: { organizationId: org } }),
      loadAiSettings(this.prisma.db, org),
    ]);
    return {
      accounts: accounts.map(accountView),
      apps: apps.map((a) => ({
        platform: a.platform,
        clientId: a.clientId,
        updatedAt: a.updatedAt.toISOString(),
      })),
      redirectUrls: Object.fromEntries(
        OAUTH_PLATFORMS.map((p) => [p, this.redirectUrl(p as OAuthPlatform)]),
      ),
      ai: aiView(ai),
      can: { manage: Boolean(scopeFilter(actor, 'social_account.manage')) },
    };
  }

  private get graph() {
    const deps = this.social.deps;
    return { base: deps.graphBase, version: deps.graphVersion };
  }

  /**
   * Checks a Page token call by call (`GET /me`, `debug_token`, the Page, conversations, posts,
   * comments) without saving or subscribing anything. The token is used exactly as submitted
   * (trimmed) and never returned or logged.
   */
  async checkMeta(
    actor: StaffActor,
    input: z.output<typeof socialMetaConnectSchema>,
  ): Promise<MetaCheckView> {
    this.manager(actor);
    const token = await this.pageTokenFor(actor, input.pageId, input.accessToken);
    const { report } = await checkMetaPageToken(fetch, this.graph, input.pageId, token);
    return report;
  }

  /** The business's Meta app (ADR 0016), used to make a pasted User token long-lived. */
  private async metaApp(actor: StaffActor): Promise<{ appId: string; appSecret: string } | null> {
    const a = await this.prisma.db.metaApp.findUnique({
      where: { organizationId: actor.organizationId },
    });
    return a
      ? { appId: a.appId, appSecret: this.crypto.decrypt(a.appSecretEnc, META_APP_SECRET_CONTEXT) }
      : null;
  }

  /** The Pages a pasted token can connect, without returning any token (ADR 0056). */
  async metaPages(
    actor: StaffActor,
    input: z.output<typeof socialMetaPagesSchema>,
  ): Promise<SocialMetaPagesView> {
    this.manager(actor);
    const app = await this.metaApp(actor);
    try {
      const r = await metaTokenPages(fetch, this.graph, input.accessToken, app);
      return {
        kind: r.kind,
        exchanged: r.exchanged,
        appSaved: Boolean(app),
        pages: r.pages.map((p) => ({ id: p.id, name: p.name })),
      };
    } catch (e) {
      throw Problem.validation([{ path: 'accessToken', message: this.reason(e) }]);
    }
  }

  /**
   * The Page access token to check and save for `pageId`: the pasted token when it is that Page's
   * token, otherwise the Page's own token from `GET /me/accounts` (made long-lived first when the
   * Meta app is saved). When Meta cannot say, the pasted token goes to the call-by-call check,
   * which names the failing call.
   */
  private async pageTokenFor(actor: StaffActor, pageId: string, pasted: string): Promise<string> {
    let r;
    try {
      r = await metaTokenPages(fetch, this.graph, pasted, await this.metaApp(actor));
    } catch {
      return pasted.trim();
    }
    const page = r.pages.find((p) => p.id === pageId);
    if (page) return page.token;
    if (r.kind === 'page' || !r.pages.length) return pasted.trim();
    throw Problem.validation([
      {
        path: 'pageId',
        message:
          `This token cannot manage Page ${pageId}. It can manage: ` +
          r.pages.map((p) => `${p.name} (${p.id})`).join(', ') +
          '.',
      },
    ]);
  }

  /** The same check with the saved token of a connected Facebook Page. */
  async checkAccount(actor: StaffActor, id: string): Promise<MetaCheckView> {
    this.manager(actor);
    const row = await this.own(actor, id);
    if (row.platform !== 'facebook' || !row.credentialsEnc)
      throw Problem.validation([
        { path: 'id', message: 'Only a connected Facebook Page can be checked here.' },
      ]);
    const creds = decryptCredentials(this.crypto.keyring, row.credentialsEnc);
    const { report } = await checkMetaPageToken(
      fetch,
      this.graph,
      row.externalId,
      creds.accessToken,
    );
    await this.audit.record({
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: 'social_account.checked',
      entityType: 'social_account',
      entityId: row.id,
      metadata: {
        ok: report.ok,
        tokenType: report.tokenType,
        failed: report.steps.filter((st) => st.result !== 'passed').map((st) => st.id),
      },
    });
    return report;
  }

  /**
   * Facebook Page (and its Instagram account) with a Page access token. The exact token submitted
   * (trimmed) is checked, used and stored; it is never swapped for a System User, User or App
   * token. Blocking failures (not this Page's token, wrong type, expired, Page unreadable,
   * webhook subscription refused) stop the connection with the failing call named.
   */
  async connectMeta(
    actor: StaffActor,
    input: z.output<typeof socialMetaConnectSchema>,
  ): Promise<SocialMetaConnectView> {
    this.manager(actor);
    const withLeads = Boolean(
      await this.prisma.db.leadPage.findFirst({
        where: { organizationId: actor.organizationId, pageId: input.pageId, enabled: true },
      }),
    );
    const pageToken = await this.pageTokenFor(actor, input.pageId, input.accessToken);
    let check;
    try {
      check = await checkMetaPageToken(fetch, this.graph, input.pageId, pageToken, {
        subscribe: { withLeads },
      });
    } catch (e) {
      throw Problem.validation([{ path: 'accessToken', message: this.reason(e) }]);
    }
    const page = check.page;
    if (!check.report.ok || !page)
      throw Problem.validation([
        {
          path: 'accessToken',
          message: metaCheckReason(check.report) || 'The token check failed.',
        },
      ]);
    const org = actor.organizationId;
    const credentialsEnc = encryptCredentials(this.crypto.keyring, { accessToken: pageToken });
    const expires = check.report.expiresAt;
    const tokenExpiresAt = expires && expires !== 'never' ? new Date(expires) : null;
    const now = new Date();
    const rows = await this.prisma.db.$transaction(async (tx) => {
      const fb = await tx.socialAccount.upsert({
        where: {
          organizationId_platform_externalId: {
            organizationId: org,
            platform: 'facebook',
            externalId: page.externalId,
          },
        },
        create: {
          organizationId: org,
          platform: 'facebook',
          externalId: page.externalId,
          name: page.name,
          handle: page.handle,
          pictureUrl: page.pictureUrl,
          credentialsEnc,
          tokenExpiresAt,
          subscribedAt: now,
          connectedBy: actor.userId,
        },
        update: {
          name: page.name,
          handle: page.handle,
          pictureUrl: page.pictureUrl,
          credentialsEnc,
          tokenExpiresAt,
          enabled: true,
          subscribedAt: now,
          lastError: null,
          lastErrorAt: null,
        },
      });
      const out = [fb];
      if (page.instagram) {
        const ig = await tx.socialAccount.upsert({
          where: {
            organizationId_platform_externalId: {
              organizationId: org,
              platform: 'instagram',
              externalId: page.instagram.externalId,
            },
          },
          create: {
            organizationId: org,
            platform: 'instagram',
            externalId: page.instagram.externalId,
            name: page.instagram.name,
            handle: page.instagram.handle,
            pictureUrl: page.instagram.pictureUrl,
            parentId: fb.id,
            subscribedAt: now,
            connectedBy: actor.userId,
          },
          update: {
            name: page.instagram.name,
            handle: page.instagram.handle,
            pictureUrl: page.instagram.pictureUrl,
            parentId: fb.id,
            enabled: true,
            subscribedAt: now,
          },
        });
        out.push(ig);
      }
      await this.audit.recordIn(tx, {
        organizationId: org,
        actorId: actor.userId,
        action: 'social_account.connected',
        entityType: 'social_account',
        entityId: fb.id,
        metadata: {
          platform: 'facebook',
          pageId: page.externalId,
          instagram: page.instagram?.externalId ?? null,
          tokenType: check.report.tokenType,
          fromUserToken: pageToken !== input.accessToken.trim(),
          tokenExpiresAt: expires ?? null,
          warnings: check.report.steps.filter((st) => st.result === 'warning').map((st) => st.id),
        },
      });
      return out;
    });
    return { accounts: rows.map(accountView), check: check.report };
  }

  async saveApp(actor: StaffActor, input: z.output<typeof socialOAuthAppSchema>): Promise<void> {
    this.manager(actor);
    const org = actor.organizationId;
    const existing = await this.prisma.db.socialOAuthApp.findUnique({
      where: { organizationId_platform: { organizationId: org, platform: input.platform } },
    });
    if (!existing && !input.clientSecret)
      throw Problem.validation([{ path: 'clientSecret', message: 'Enter the client secret.' }]);
    const secretEnc = input.clientSecret
      ? this.crypto.encrypt(input.clientSecret, appSecretContext(input.platform))
      : undefined;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialOAuthApp.upsert({
        where: { organizationId_platform: { organizationId: org, platform: input.platform } },
        create: {
          organizationId: org,
          platform: input.platform,
          clientId: input.clientId,
          secretEnc: secretEnc ?? new Uint8Array(),
          updatedBy: actor.userId,
        },
        update: {
          clientId: input.clientId,
          ...(secretEnc ? { secretEnc } : {}),
          updatedBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: org,
        actorId: actor.userId,
        action: 'social_app.saved',
        entityType: 'social_oauth_app',
        entityId: null,
        metadata: { platform: input.platform, secretChanged: Boolean(secretEnc) },
      });
    });
  }

  /** The platform's sign-in page; the state carries who asked, encrypted and short-lived. */
  async oauthStart(actor: StaffActor, platform: string): Promise<{ url: string }> {
    this.manager(actor);
    if (!isOAuthPlatform(platform)) throw Problem.notFound();
    const app = await loadOAuthApp(
      this.prisma.db,
      this.crypto.keyring,
      actor.organizationId,
      platform,
    );
    if (!app)
      throw Problem.notConfigured(
        `Save the ${OAUTH[platform].label} app's client id and secret first.`,
      );
    const pkce = OAUTH[platform].pkce ? pkcePair() : null;
    const state: OAuthState = {
      o: actor.organizationId,
      u: actor.userId,
      p: platform,
      v: pkce?.verifier ?? null,
      e: Date.now() + STATE_TTL_MS,
    };
    const token = Buffer.from(this.crypto.encrypt(JSON.stringify(state), STATE_CONTEXT)).toString(
      'base64url',
    );
    return {
      url: authorizeUrl(
        platform,
        app.clientId,
        this.redirectUrl(platform),
        token,
        pkce?.challenge ?? null,
      ),
    };
  }

  /**
   * The platform sends the person back here. Returns where to send the browser: the settings
   * screen with the result.
   */
  async oauthCallback(
    actor: StaffActor,
    platform: string,
    q: { code?: unknown; state?: unknown; error?: unknown; error_description?: unknown },
  ): Promise<string> {
    const back = (params: Record<string, string>) =>
      `${this.social.staffOrigin}/settings/social?${new URLSearchParams(params).toString()}`;
    try {
      this.manager(actor);
      if (!isOAuthPlatform(platform)) throw new SocialApiError('Unknown platform.');
      if (typeof q.error === 'string')
        throw new SocialApiError(
          typeof q.error_description === 'string' ? q.error_description : q.error,
        );
      if (typeof q.code !== 'string' || typeof q.state !== 'string')
        throw new SocialApiError('The platform did not send a sign-in code.');
      let state: OAuthState;
      try {
        state = JSON.parse(
          this.crypto.decrypt(Buffer.from(q.state, 'base64url'), STATE_CONTEXT),
        ) as OAuthState;
      } catch {
        throw new SocialApiError('The sign-in link is not valid. Start again.');
      }
      if (
        state.e < Date.now() ||
        state.p !== platform ||
        state.o !== actor.organizationId ||
        state.u !== actor.userId
      )
        throw new SocialApiError(
          'The sign-in took too long or was started by someone else. Start again.',
        );
      const app = await loadOAuthApp(
        this.prisma.db,
        this.crypto.keyring,
        actor.organizationId,
        platform,
      );
      if (!app) throw new SocialApiError('The developer app was removed.');
      const creds = await exchangeCode(
        fetch,
        platform,
        app,
        q.code,
        this.redirectUrl(platform),
        state.v,
      );
      const found = await findOAuthAccounts(
        fetch,
        platform,
        creds.accessToken,
        this.social.deps.linkedinVersion,
      );
      if (!found.length)
        throw new SocialApiError(
          platform === 'linkedin'
            ? 'This LinkedIn member is not an administrator of any company page.'
            : platform === 'youtube'
              ? 'This Google account has no YouTube channel.'
              : 'No account was found.',
        );
      const credentialsEnc = encryptCredentials(this.crypto.keyring, creds);
      const tokenExpiresAt = creds.expiresAt ? new Date(creds.expiresAt) : null;
      await this.prisma.db.$transaction(async (tx) => {
        for (const f of found) {
          const row = await tx.socialAccount.upsert({
            where: {
              organizationId_platform_externalId: {
                organizationId: actor.organizationId,
                platform,
                externalId: f.externalId,
              },
            },
            create: {
              organizationId: actor.organizationId,
              platform,
              externalId: f.externalId,
              name: f.name,
              handle: f.handle,
              pictureUrl: f.pictureUrl,
              credentialsEnc,
              tokenExpiresAt,
              connectedBy: actor.userId,
            },
            update: {
              name: f.name,
              handle: f.handle,
              pictureUrl: f.pictureUrl,
              credentialsEnc,
              tokenExpiresAt,
              enabled: true,
              lastError: null,
              lastErrorAt: null,
            },
          });
          await this.audit.recordIn(tx, {
            organizationId: actor.organizationId,
            actorId: actor.userId,
            action: 'social_account.connected',
            entityType: 'social_account',
            entityId: row.id,
            metadata: { platform, externalId: f.externalId },
          });
        }
      });
      return back({ connected: platform, count: String(found.length) });
    } catch (e) {
      return back({ error: this.reason(e).slice(0, 300) });
    }
  }

  async setEnabled(actor: StaffActor, id: string, enabled: boolean): Promise<void> {
    this.manager(actor);
    const row = await this.own(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialAccount.update({ where: { id: row.id }, data: { enabled } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: enabled ? 'social_account.enabled' : 'social_account.paused',
        entityType: 'social_account',
        entityId: row.id,
      });
    });
  }

  /** Forgets the tokens (and the Instagram account reached through a Page). History stays. */
  async disconnect(actor: StaffActor, id: string): Promise<void> {
    this.manager(actor);
    const row = await this.own(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialAccount.updateMany({
        where: { OR: [{ id: row.id }, { parentId: row.id }] },
        data: { credentialsEnc: null, enabled: false, subscribedAt: null, tokenExpiresAt: null },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: 'social_account.disconnected',
        entityType: 'social_account',
        entityId: row.id,
        metadata: { platform: row.platform },
      });
    });
  }

  async saveAi(
    actor: StaffActor,
    input: z.output<typeof socialAiSettingsSchema>,
  ): Promise<SocialAiSettingsView> {
    this.manager(actor);
    const org = actor.organizationId;
    const current = await loadAiSettings(this.prisma.db, org);
    const keyField = (
      provider: 'anthropic' | 'openai' | 'gemini',
      value: string | null | undefined,
      saved: string | null | undefined,
    ): string | null => {
      if (value === null) return null;
      if (!value) return saved ?? null;
      return Buffer.from(this.crypto.encrypt(value, AI_KEY_CONTEXT(provider))).toString('base64');
    };
    const next: StoredAiSettings = {
      textProvider: input.textProvider,
      textModel: input.textModel,
      imageModel: input.imageModel,
      imageProvider: input.imageProvider ?? current.imageProvider,
      anthropicKeyEnc: keyField('anthropic', input.anthropicKey, current.anthropicKeyEnc),
      openaiKeyEnc: keyField('openai', input.openaiKey, current.openaiKeyEnc),
      geminiKeyEnc: keyField('gemini', input.geminiKey, current.geminiKeyEnc),
      brandVoice: input.brandVoice,
      imageStyle: input.imageStyle,
      language: input.language,
      hashtags: input.hashtags,
      prepareHours: input.prepareHours,
    };
    await this.prisma.db.$transaction(async (tx) => {
      await tx.appSetting.upsert({
        where: { organizationId_key: { organizationId: org, key: AI_SETTINGS_KEY } },
        create: {
          organizationId: org,
          key: AI_SETTINGS_KEY,
          value: { ...next },
          updatedBy: actor.userId,
        },
        update: { value: { ...next }, updatedBy: actor.userId },
      });
      await this.audit.recordIn(tx, {
        organizationId: org,
        actorId: actor.userId,
        action: 'social_ai.saved',
        entityType: 'app_setting',
        entityId: null,
        metadata: {
          textProvider: next.textProvider,
          textModel: next.textModel,
          imageModel: next.imageModel,
          imageProvider: next.imageProvider,
          anthropicKeyChanged: next.anthropicKeyEnc !== current.anthropicKeyEnc,
          openaiKeyChanged: next.openaiKeyEnc !== current.openaiKeyEnc,
          geminiKeyChanged: next.geminiKeyEnc !== current.geminiKeyEnc,
        },
      });
    });
    return aiView(next);
  }

  private async own(actor: StaffActor, id: string) {
    const row = await this.prisma.db.socialAccount.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!row) throw Problem.notFound();
    return row;
  }

  private reason(e: unknown): string {
    if (e instanceof SocialApiError) return e.message;
    if (e instanceof Problem) return e.message;
    return 'Something went wrong. Try again.';
  }
}
