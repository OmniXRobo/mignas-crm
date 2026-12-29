import { Injectable } from '@nestjs/common';
import {
  AI_KEY_CONTEXT,
  AI_SETTINGS_KEY,
  accessToken,
  aiView,
  askText,
  drawImage,
  generationSize,
  logoPng,
  usageRecorder,
  authorizeUrl,
  checkInstagramAccount,
  checkMetaPageToken,
  decryptCredentials,
  encryptCredentials,
  exchangeCode,
  findOAuthAccounts,
  type InstagramCheckOutcome,
  isAuthError,
  isLinkedInProfile,
  isOAuthPlatform,
  LINKEDIN_PROFILE_SETTINGS,
  loadAiSettings,
  loadOAuthApp,
  type OAuthPlatform,
  OAUTH,
  oauthRouteOf,
  oauthSecretContext,
  metaCheckReason,
  metaTokenPages,
  pkcePair,
  SocialApiError,
  type StoredAiSettings,
  loadPublishingSettings,
  releaseAccountHold,
  signInExpiresAt,
  signInStatus,
} from '@flydesk/social';
import {
  type MetaCheckView,
  OAUTH_ROUTES,
  scopeFilter,
  type SocialAiTestView,
  type SocialAiUsageView,
  type SocialAccountView,
  type socialAiSettingsSchema,
  type SocialAiSettingsView,
  type socialMetaConnectSchema,
  type SocialMetaConnectView,
  type socialMetaPagesSchema,
  type SocialMetaPagesView,
  type socialOAuthAppSchema,
  type SocialReconnectView,
  type SocialSetupView,
} from '@flydesk/shared';
import type { Prisma } from '@flydesk/db';
import type { Response } from 'express';
import { uuidv7 } from 'uuidv7';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SocialBufferService } from './social-buffer.service.js';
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

function signInView(a: AccountRow | null): SocialAccountView['signIn'] {
  const s = a ? signInStatus(a) : { state: 'ok' as const, end: null };
  return { state: s.state, expiresAt: s.end?.toISOString() ?? null };
}

/**
 * How an account looks in Settings. An Instagram account has no token of its own: it uses its
 * Facebook Page's, so it is only receiving while that Page is connected and switched on. An
 * account whose last error is the platform refusing the sign-in is never shown as receiving
 * (ADR 0057).
 */
export function accountView(a: AccountRow, parent: AccountRow | null = null): SocialAccountView {
  const linkedinProfile = isLinkedInProfile(a);
  const polled = ['youtube', 'x', 'linkedin'].includes(a.platform) && !linkedinProfile;
  const hasToken = a.parentId
    ? Boolean(parent?.enabled && parent.credentialsEnc)
    : Boolean(a.credentialsEnc);
  const authFailed =
    isAuthError(a.lastError) || Boolean(a.parentId && isAuthError(parent?.lastError));
  return {
    id: a.id,
    platform: a.platform,
    externalId: a.externalId,
    name: a.name,
    handle: a.handle,
    pictureUrl: a.pictureUrl,
    enabled: a.enabled,
    receiving: a.enabled && hasToken && !authFailed && (polled || Boolean(a.subscribedAt)),
    linkedinProfile,
    authFailed,
    parentId: a.parentId,
    verifiedAt: a.verifiedAt?.toISOString() ?? null,
    tokenExpiresAt: a.tokenExpiresAt?.toISOString() ?? null,
    signIn: signInView(a.parentId ? parent : a),
    lastError: a.lastError,
    lastErrorAt: a.lastErrorAt?.toISOString() ?? null,
    connectedAt: a.createdAt.toISOString(),
    publishVia: a.publishVia === 'buffer' ? 'buffer' : 'direct',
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
    private readonly buffer: SocialBufferService,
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
    const byId = new Map(accounts.map((a) => [a.id, a]));
    return {
      accounts: accounts.map((a) =>
        accountView(a, a.parentId ? (byId.get(a.parentId) ?? null) : null),
      ),
      apps: apps.map((a) => ({
        platform: a.platform,
        kind: a.kind === 'profile' ? ('profile' as const) : ('default' as const),
        clientId: a.clientId,
        updatedAt: a.updatedAt.toISOString(),
      })),
      redirectUrls: Object.fromEntries(OAUTH_ROUTES.map((p) => [p, this.redirectUrl(p)])),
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

  /**
   * Check connection for a saved Facebook Page or Instagram account, with the token it really uses
   * (an Instagram account uses its Page's token). Nothing changes at Meta. A pass clears the
   * account's old error and lifts pauses for an expired sign-in; a refused sign-in is recorded on
   * the account, so it no longer shows as receiving (ADR 0057).
   */
  async checkAccount(actor: StaffActor, id: string): Promise<MetaCheckView> {
    this.manager(actor);
    const row = await this.own(actor, id);
    if (row.platform !== 'facebook' && row.platform !== 'instagram')
      throw Problem.validation([
        { path: 'id', message: 'Only Facebook Pages and Instagram accounts can be checked here.' },
      ]);
    const fb = await this.pageOf(actor, row);
    const token = this.pageToken(fb);
    if (row.platform === 'instagram') {
      const outcome = await checkInstagramAccount(fetch, this.graph, fb.externalId, token);
      await this.applyInstagram(actor, fb, outcome, 'social_account.checked');
      return outcome.report;
    }
    const { report } = await checkMetaPageToken(fetch, this.graph, fb.externalId, token);
    const authFailed = report.steps.some(
      (st) => st.result === 'failed' && (st.code === 190 || st.status === 401),
    );
    const now = new Date();
    await this.prisma.db.$transaction(async (tx) => {
      if (report.ok) {
        await tx.socialAccount.update({
          where: { id: fb.id },
          data: { lastError: null, lastErrorAt: null, verifiedAt: now },
        });
        await this.liftAuthHolds(tx, actor, [fb.id]);
      } else if (authFailed) {
        await tx.socialAccount.update({
          where: { id: fb.id },
          data: { lastError: metaCheckReason(report).slice(0, 1000), lastErrorAt: now },
        });
      }
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: 'social_account.checked',
        entityType: 'social_account',
        entityId: fb.id,
        metadata: {
          ok: report.ok,
          tokenType: report.tokenType,
          failed: report.steps.filter((st) => st.result !== 'passed').map((st) => st.id),
        },
      });
    });
    return report;
  }

  /**
   * Reconnect a saved Facebook Page or its Instagram account without pasting a token: the Page's
   * saved token is checked again, the app is subscribed to the Page's webhooks again, and the
   * linked Instagram account is rediscovered, checked and synced to that token (ADR 0057). When
   * Meta refuses the saved token itself, the person is asked for a new one.
   */
  async reconnectAccount(actor: StaffActor, id: string): Promise<SocialReconnectView> {
    this.manager(actor);
    const row = await this.own(actor, id);
    if (row.platform !== 'facebook' && row.platform !== 'instagram')
      throw Problem.validation([
        { path: 'id', message: 'Only Facebook Pages and Instagram accounts reconnect here.' },
      ]);
    const fb = await this.pageOf(actor, row);
    const token = this.pageToken(fb);
    const withLeads = Boolean(
      await this.prisma.db.leadPage.findFirst({
        where: { organizationId: actor.organizationId, pageId: fb.externalId, enabled: true },
      }),
    );
    let check;
    try {
      check = await checkMetaPageToken(fetch, this.graph, fb.externalId, token, {
        subscribe: { withLeads },
      });
    } catch (e) {
      throw Problem.validation([{ path: 'id', message: this.reason(e) }]);
    }
    const now = new Date();
    if (!check.report.ok || !check.page) {
      const reason = metaCheckReason(check.report) || 'The Page token check failed.';
      const refused = check.report.steps.some(
        (st) => st.result === 'failed' && (st.code === 190 || st.status === 401),
      );
      if (refused)
        await this.prisma.db.socialAccount.update({
          where: { id: fb.id },
          data: { lastError: reason.slice(0, 1000), lastErrorAt: now },
        });
      throw Problem.validation([
        {
          path: 'id',
          message: refused
            ? `${reason} The saved Page token no longer works: connect the Page again with a new Page access token.`
            : reason,
        },
      ]);
    }
    const page = check.page;
    const expires = check.report.expiresAt;
    let holdsResolved = 0;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialAccount.update({
        where: { id: fb.id },
        data: {
          name: page.name,
          handle: page.handle,
          pictureUrl: page.pictureUrl,
          enabled: true,
          subscribedAt: now,
          tokenExpiresAt: expires && expires !== 'never' ? new Date(expires) : null,
          lastError: null,
          lastErrorAt: null,
          verifiedAt: now,
        },
      });
      holdsResolved += await this.liftAuthHolds(tx, actor, [fb.id]);
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: 'social_account.reconnected',
        entityType: 'social_account',
        entityId: fb.id,
        metadata: {
          platform: 'facebook',
          pageId: fb.externalId,
          tokenType: check.report.tokenType,
        },
      });
    });
    let instagram: MetaCheckView | null = null;
    if (page.instagram || (await this.childrenOf(fb.id)).length) {
      const outcome = await checkInstagramAccount(fetch, this.graph, fb.externalId, token);
      holdsResolved += await this.applyInstagram(actor, fb, outcome, 'social_account.reconnected');
      instagram = outcome.report;
    }
    const rows = await this.prisma.db.socialAccount.findMany({
      where: { organizationId: actor.organizationId, OR: [{ id: fb.id }, { parentId: fb.id }] },
      orderBy: { platform: 'asc' },
    });
    const parent = rows.find((r) => r.id === fb.id) ?? null;
    return {
      accounts: rows.map((r) => accountView(r, r.parentId ? parent : null)),
      check: check.report,
      instagram,
      holdsResolved,
    };
  }

  /** The Facebook Page account whose token `row` uses (itself, or an Instagram account's Page). */
  private async pageOf(actor: StaffActor, row: AccountRow): Promise<AccountRow> {
    if (row.platform === 'facebook') return row;
    if (!row.parentId)
      throw Problem.validation([
        {
          path: 'id',
          message:
            'This Instagram account is not linked to a Facebook Page here. Connect the Page.',
        },
      ]);
    return this.own(actor, row.parentId);
  }

  private pageToken(fb: AccountRow): string {
    if (!fb.credentialsEnc || !fb.enabled)
      throw Problem.validation([
        {
          path: 'id',
          message: 'The Facebook Page is disconnected or switched off. Connect it again first.',
        },
      ]);
    return decryptCredentials(this.crypto.keyring, fb.credentialsEnc).accessToken;
  }

  private childrenOf(fbId: string) {
    return this.prisma.db.socialAccount.findMany({
      where: { parentId: fbId, platform: 'instagram' },
    });
  }

  /**
   * Saves what an Instagram check found. A pass: the account the Page is linked to now is saved
   * under the Page (created if the Page was linked to a new account), its old error is cleared and
   * its pauses for an expired sign-in are lifted. An account the Page is no longer linked to is
   * switched off with a note, never deleted, so its conversations and history stay. A failure is
   * written on the account. Returns how many pauses were lifted.
   */
  private async applyInstagram(
    actor: StaffActor,
    fb: AccountRow,
    outcome: InstagramCheckOutcome,
    action: string,
  ): Promise<number> {
    const org = actor.organizationId;
    const now = new Date();
    const linked = outcome.instagram;
    const children = await this.childrenOf(fb.id);
    const reason = metaCheckReason(outcome.report).slice(0, 1000);
    let lifted = 0;
    await this.prisma.db.$transaction(async (tx) => {
      let igId: string | null = null;
      if (linked) {
        const ok = outcome.report.ok;
        const ig = await tx.socialAccount.upsert({
          where: {
            organizationId_platform_externalId: {
              organizationId: org,
              platform: 'instagram',
              externalId: linked.externalId,
            },
          },
          create: {
            organizationId: org,
            platform: 'instagram',
            externalId: linked.externalId,
            name: linked.name,
            handle: linked.handle,
            pictureUrl: linked.pictureUrl,
            parentId: fb.id,
            subscribedAt: fb.subscribedAt ?? now,
            connectedBy: actor.userId,
            ...(ok ? { verifiedAt: now } : { lastError: reason, lastErrorAt: now }),
          },
          update: {
            name: linked.name,
            handle: linked.handle,
            pictureUrl: linked.pictureUrl,
            parentId: fb.id,
            subscribedAt: fb.subscribedAt ?? now,
            // Reconnecting is an explicit request to use the account again; a check is not.
            ...(action === 'social_account.reconnected' && ok ? { enabled: true } : {}),
            ...(ok
              ? { lastError: null, lastErrorAt: null, verifiedAt: now }
              : { lastError: reason, lastErrorAt: now }),
          },
        });
        igId = ig.id;
        if (ok) lifted += await this.liftAuthHolds(tx, actor, [ig.id]);
      } else if (!outcome.report.ok) {
        // Meta did not say which account is linked (the Page token was refused, or the link is
        // gone): the reason goes on the accounts reached through this Page.
        for (const c of children)
          await tx.socialAccount.update({
            where: { id: c.id },
            data: { lastError: reason, lastErrorAt: now },
          });
      }
      if (linked)
        for (const c of children.filter((x) => x.id !== igId))
          await tx.socialAccount.update({
            where: { id: c.id },
            data: {
              enabled: false,
              subscribedAt: null,
              lastError: `The Facebook Page is now linked to Instagram ${linked.handle ?? linked.externalId}, not to this account. Its history is kept.`,
              lastErrorAt: now,
            },
          });
      await this.audit.recordIn(tx, {
        organizationId: org,
        actorId: actor.userId,
        action,
        entityType: 'social_account',
        entityId: igId ?? children[0]?.id ?? fb.id,
        metadata: {
          platform: 'instagram',
          pageId: fb.externalId,
          instagram: linked?.externalId ?? null,
          ok: outcome.report.ok,
          authFailed: outcome.authFailed,
          failed: outcome.report.steps.filter((st) => st.result !== 'passed').map((st) => st.id),
          relinkedFrom: children.filter((x) => x.id !== igId).map((x) => x.externalId),
          holdsLifted: lifted,
        },
      });
    });
    return lifted;
  }

  /**
   * Lifts the publishing pauses that an expired or refused sign-in opened on these accounts, now
   * that the token was checked and works (ADR 0054, 0057). Pauses for other reasons (spam, rate
   * limits, repeated failures) end by themselves or wait for a person. What waited up to a day goes
   * out one post at a time; older posts are left out with the reason (ADR 0074).
   */
  private async liftAuthHolds(
    tx: Prisma.TransactionClient,
    actor: StaffActor,
    accountIds: string[],
  ): Promise<number> {
    const holds = await tx.socialPublishingHold.findMany({
      where: {
        organizationId: actor.organizationId,
        scope: 'account',
        accountId: { in: accountIds },
        kind: { in: ['token_expired', 'permission'] },
        resolvedAt: null,
      },
    });
    if (!holds.length) return 0;
    const settings = await loadPublishingSettings(tx, actor.organizationId);
    for (const h of holds) {
      if (!h.accountId) continue;
      const r = await releaseAccountHold(
        tx,
        { ...h, accountId: h.accountId },
        {
          by: actor.userId,
          note: 'Lifted automatically: the account was checked and its sign-in works.',
          waiting: 'recent',
          settings,
          now: new Date(),
        },
      );
      if (!r) continue;
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: 'social_hold.resolved',
        entityType: 'social_publishing_hold',
        entityId: h.id,
        metadata: {
          scope: h.scope,
          kind: h.kind,
          automatic: true,
          released: r.released,
          skipped: r.skipped,
        },
      });
    }
    return holds.length;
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
          verifiedAt: now,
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
          verifiedAt: now,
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
    // The Instagram account now uses this Page's token: check it with that token, and only then
    // clear its old error and lift its pauses (ADR 0057).
    const fbRow = rows[0];
    if (fbRow && rows.length > 1) {
      const outcome = await checkInstagramAccount(fetch, this.graph, page.externalId, pageToken);
      await this.applyInstagram(actor, fbRow, outcome, 'social_account.checked');
    }
    if (fbRow) await this.prisma.db.$transaction((tx) => this.liftAuthHolds(tx, actor, [fbRow.id]));
    const saved = await this.prisma.db.socialAccount.findMany({
      where: { id: { in: rows.map((r) => r.id) } },
      orderBy: { platform: 'asc' },
    });
    const parent = saved.find((r) => r.platform === 'facebook') ?? null;
    return {
      accounts: saved.map((r) => accountView(r, r.parentId ? parent : null)),
      check: check.report,
    };
  }

  async saveApp(actor: StaffActor, input: z.output<typeof socialOAuthAppSchema>): Promise<void> {
    this.manager(actor);
    const org = actor.organizationId;
    const { platform, kind } = input;
    const route: OAuthPlatform = kind === 'profile' ? 'linkedin_profile' : platform;
    const key = { organizationId_platform_kind: { organizationId: org, platform, kind } };
    const existing = await this.prisma.db.socialOAuthApp.findUnique({ where: key });
    if (!existing && !input.clientSecret)
      throw Problem.validation([{ path: 'clientSecret', message: 'Enter the client secret.' }]);
    const secretEnc = input.clientSecret
      ? this.crypto.encrypt(input.clientSecret, oauthSecretContext(route))
      : undefined;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialOAuthApp.upsert({
        where: key,
        create: {
          organizationId: org,
          platform,
          kind,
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
        metadata: { platform, kind, secretChanged: Boolean(secretEnc) },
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
        platform === 'linkedin_profile'
          ? "Save the LinkedIn personal-profile app's client id and secret first."
          : `Save the ${OAUTH[platform].label} app's client id and secret first.`,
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
      `${this.social.staffOrigin}/social/manage?${new URLSearchParams({ tab: 'accounts', ...params }).toString()}`;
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
      const accountPlatform = OAUTH[platform].platform;
      const profile = platform === 'linkedin_profile';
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
      const signInEnd = signInExpiresAt(creds);
      await this.prisma.db.$transaction(async (tx) => {
        for (const f of found) {
          const row = await tx.socialAccount.upsert({
            where: {
              organizationId_platform_externalId: {
                organizationId: actor.organizationId,
                platform: accountPlatform,
                externalId: f.externalId,
              },
            },
            create: {
              organizationId: actor.organizationId,
              platform: accountPlatform,
              externalId: f.externalId,
              name: f.name,
              handle: f.handle,
              pictureUrl: f.pictureUrl,
              credentialsEnc,
              tokenExpiresAt,
              signInExpiresAt: signInEnd,
              connectedBy: actor.userId,
              ...(profile ? { settings: LINKEDIN_PROFILE_SETTINGS } : {}),
            },
            update: {
              ...(profile ? { settings: LINKEDIN_PROFILE_SETTINGS } : {}),
              name: f.name,
              handle: f.handle,
              pictureUrl: f.pictureUrl,
              credentialsEnc,
              tokenExpiresAt,
              signInExpiresAt: signInEnd,
              expiryNotifiedAt: null,
              enabled: true,
              lastError: null,
              lastErrorAt: null,
            },
          });
          // Connected again: the pause for the ended sign-in ends and what waited goes out.
          await this.liftAuthHolds(tx, actor, [row.id]);
          await this.audit.recordIn(tx, {
            organizationId: actor.organizationId,
            actorId: actor.userId,
            action: 'social_account.connected',
            entityType: 'social_account',
            entityId: row.id,
            metadata: { platform: accountPlatform, route: platform, externalId: f.externalId },
          });
        }
      });
      return back({ connected: accountPlatform, count: String(found.length) });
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
        data: {
          credentialsEnc: null,
          enabled: false,
          subscribedAt: null,
          tokenExpiresAt: null,
          signInExpiresAt: null,
          expiryNotifiedAt: null,
        },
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
      brand: input.brand ?? current.brand,
      logoKey: current.logoKey ?? null,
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

  // ───────────── AI settings: logo, test and usage (ADR 0061) ─────────────

  private async storeAi(actor: StaffActor, next: StoredAiSettings, action: string, meta: object) {
    await this.prisma.db.$transaction(async (tx) => {
      await tx.appSetting.upsert({
        where: {
          organizationId_key: { organizationId: actor.organizationId, key: AI_SETTINGS_KEY },
        },
        create: {
          organizationId: actor.organizationId,
          key: AI_SETTINGS_KEY,
          value: { ...next },
          updatedBy: actor.userId,
        },
        update: { value: { ...next }, updatedBy: actor.userId },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action,
        entityType: 'app_setting',
        entityId: null,
        metadata: { ...meta },
      });
    });
  }

  /** The logo AI pictures use. Replaces the saved one. */
  async saveLogo(actor: StaffActor, bytes: Uint8Array): Promise<SocialAiSettingsView> {
    this.manager(actor);
    const deps = this.social.deps;
    if (!deps.store) throw Problem.notConfigured('File storage is not set up on this server.');
    let png: Uint8Array;
    try {
      png = await logoPng(bytes);
    } catch (e) {
      throw Problem.validation([
        { path: 'file', message: e instanceof SocialApiError ? e.message : 'Choose a logo.' },
      ]);
    }
    const current = await loadAiSettings(this.prisma.db, actor.organizationId);
    const key = `social/${actor.organizationId}/brand/logo-${uuidv7()}.png`;
    await deps.store.put(key, png, 'image/png');
    const next: StoredAiSettings = { ...current, logoKey: key };
    await this.storeAi(actor, next, 'social_ai.logo_saved', { bytes: png.byteLength });
    return aiView(next);
  }

  async removeLogo(actor: StaffActor): Promise<SocialAiSettingsView> {
    this.manager(actor);
    const current = await loadAiSettings(this.prisma.db, actor.organizationId);
    const next: StoredAiSettings = { ...current, logoKey: null };
    await this.storeAi(actor, next, 'social_ai.logo_removed', {});
    return aiView(next);
  }

  async logo(actor: StaffActor, res: Response): Promise<void> {
    if (!scopeFilter(actor, 'social_post.create') && !scopeFilter(actor, 'social_account.manage'))
      throw Problem.forbidden();
    const s = await loadAiSettings(this.prisma.db, actor.organizationId);
    const store = this.social.deps.store;
    if (!s.logoKey || !store) throw Problem.notFound();
    const bytes = await store.bytes(s.logoKey);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.end(Buffer.from(bytes));
  }

  /**
   * Test connection: one tiny request to the chosen text model, or a small picture from the
   * image model, with the saved key. The answer says what the provider said.
   */
  async testAi(actor: StaffActor, what: 'text' | 'image'): Promise<SocialAiTestView> {
    this.manager(actor);
    const s = await loadAiSettings(this.prisma.db, actor.organizationId);
    const started = Date.now();
    const usage = usageRecorder(this.prisma.db, actor.organizationId, 'test', actor.userId);
    const provider = what === 'image' ? 'openai' : s.textProvider;
    const model = what === 'image' ? s.imageModel : s.textModel;
    try {
      if (what === 'image') {
        await drawImage(
          fetch,
          this.crypto.keyring,
          s,
          'A plain gold circle on a navy background.',
          generationSize(s.imageModel, 1024, 1024),
          {
            onUsage: usage,
          },
        );
      } else {
        const answer = await askText(
          fetch,
          this.crypto.keyring,
          s,
          'Answer with JSON only.',
          'Reply exactly {"ok": true}',
          null,
          usage,
        );
        if (!answer.includes('ok'))
          throw new SocialApiError('The model answered, but not as asked.');
      }
      return {
        ok: true,
        provider,
        model,
        message: 'Connected: the model answered.',
        ms: Date.now() - started,
      };
    } catch (e) {
      return {
        ok: false,
        provider,
        model,
        message: e instanceof SocialApiError ? e.message : 'The request failed.',
        ms: Date.now() - started,
      };
    }
  }

  /** AI use this calendar month, by provider and model, with the estimated cost. */
  async aiUsage(actor: StaffActor): Promise<SocialAiUsageView> {
    this.manager(actor);
    const now = new Date();
    const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const rows = await this.prisma.db.socialAiUsage.groupBy({
      by: ['provider', 'model', 'kind'],
      where: { organizationId: actor.organizationId, createdAt: { gte: since } },
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true, images: true, costMicros: true },
    });
    const unpriced = await this.prisma.db.socialAiUsage.count({
      where: { organizationId: actor.organizationId, createdAt: { gte: since }, costMicros: null },
    });
    const out = rows.map((r) => ({
      provider: r.provider,
      model: r.model,
      kind: r.kind === 'image' ? ('image' as const) : ('text' as const),
      calls: r._count._all,
      inputTokens: r._sum.inputTokens ?? 0,
      outputTokens: r._sum.outputTokens ?? 0,
      images: r._sum.images ?? 0,
      costUsd: r._sum.costMicros === null ? null : r._sum.costMicros / 1_000_000,
    }));
    return {
      since: since.toISOString(),
      rows: out,
      totalUsd: out.reduce((a, r) => a + (r.costUsd ?? 0), 0),
      partial: unpriced > 0,
    };
  }

  /**
   * Check Connection for any account (ADR 0061): Facebook Pages and Instagram run the full Meta
   * check; LinkedIn, X and YouTube refresh the sign-in if needed and ask the platform who the
   * token belongs to. The answer is one line for the person; failures are kept on the account.
   */
  async verifyAccount(actor: StaffActor, id: string): Promise<{ ok: boolean; message: string }> {
    this.manager(actor);
    const row = await this.own(actor, id);
    if (row.platform === 'facebook' || row.platform === 'instagram') {
      try {
        const r = await this.checkAccount(actor, id);
        return r.ok
          ? { ok: true, message: 'Connected: Meta accepted the token and its permissions.' }
          : { ok: false, message: metaCheckReason(r) };
      } catch (e) {
        return { ok: false, message: this.reason(e) };
      }
    }
    // Through Buffer (ADR 0070, 0071): Buffer is checked, not a direct sign-in.
    if (row.publishVia === 'buffer') return this.buffer.checkAccount(actor, row.id);
    const route = oauthRouteOf(row);
    if (!route)
      return {
        ok: false,
        message:
          'This platform has no official connection: its posts are prepared for you to post by hand.',
      };
    const now = new Date();
    try {
      const token = await accessToken(this.social.deps, row.id);
      const found = await findOAuthAccounts(fetch, route, token, this.social.deps.linkedinVersion);
      if (!found.some((f) => f.externalId === row.externalId))
        throw new SocialApiError(
          'The sign-in works, but it no longer reaches this account. Sign in again with a user who manages it.',
        );
      await this.prisma.db.socialAccount.update({
        where: { id: row.id },
        data: { lastError: null, lastErrorAt: null, verifiedAt: now },
      });
      return { ok: true, message: 'Connected: the platform confirmed this account.' };
    } catch (e) {
      const message = this.reason(e);
      await this.prisma.db.socialAccount.update({
        where: { id: row.id },
        data: { lastError: message.slice(0, 1000), lastErrorAt: now },
      });
      return { ok: false, message };
    } finally {
      await this.audit.record({
        organizationId: actor.organizationId,
        actorId: actor.userId,
        action: 'social_account.verified',
        entityType: 'social_account',
        entityId: row.id,
        metadata: { platform: row.platform },
      });
    }
  }
}
