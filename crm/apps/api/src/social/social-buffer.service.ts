import { Injectable } from '@nestjs/common';
import {
  applyBufferJobAction,
  BufferActionError,
  bufferClient,
  channelBoards,
  BufferError,
  bufferUsage,
  decryptBufferKey,
  encryptBufferKey,
  integrationLimits,
  refreshChannels,
} from '@flydesk/social';
import {
  BUFFER_PLATFORM_LABEL,
  BUFFER_PLATFORMS,
  bufferLimits,
  type BufferPlatform,
  bufferPlatformOf,
  type BufferStatus,
  type SocialBufferChannelView,
  type socialBufferChannelSchema,
  type socialBufferJobActionSchema,
  type socialBufferJobsQuerySchema,
  type SocialBufferJobsView,
  type SocialBufferJobView,
  type socialBufferPauseSchema,
  type socialBufferSettingsSchema,
  type socialBufferTestSchema,
  type SocialBufferTestView,
  type SocialBufferView,
  isBufferPlatform,
  scopeFilter,
} from '@flydesk/shared';
import type { Prisma } from '@flydesk/db';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SocialDepsService } from './social-deps.service.js';

const PAGE = 50;
const OPEN: BufferStatus[] = [
  'waiting_for_buffer',
  'scheduled',
  'publishing',
  'paused',
  'connection_expired',
  'rate_limited',
  'requires_review',
];
const PROBLEMS: BufferStatus[] = [
  'failed',
  'connection_expired',
  'rate_limited',
  'requires_review',
];

/**
 * Settings → Social media → Publishing through Buffer, and the Buffer queue screen (ADR 0070,
 * 0071). Buffer publishes X, TikTok and Pinterest. Administrators (`social_account.manage`) manage the
 * connection; people who approve posts (`social_post.approve`) see the queue and act on it. The
 * API key is encrypted at rest and never returned, logged or put in an audit entry.
 */
@Injectable()
export class SocialBufferService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly social: SocialDepsService,
  ) {}

  private can(actor: StaffActor) {
    return {
      manage: Boolean(scopeFilter(actor, 'social_account.manage')),
      approve: Boolean(scopeFilter(actor, 'social_post.approve')),
    };
  }

  private manager(actor: StaffActor): void {
    if (!this.can(actor).manage) throw Problem.forbidden();
  }

  private reader(actor: StaffActor): void {
    const c = this.can(actor);
    if (!c.manage && !c.approve) throw Problem.forbidden();
  }

  private async row(org: string) {
    return this.prisma.db.socialBufferIntegration.findUnique({ where: { organizationId: org } });
  }

  private record(
    actor: StaffActor,
    action: string,
    entityId: string | null,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record({
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action,
      entityType: 'social_buffer_integration',
      entityId,
      metadata: metadata as Prisma.InputJsonObject,
    });
  }

  async view(actor: StaffActor): Promise<SocialBufferView> {
    this.reader(actor);
    const org = actor.organizationId;
    const i = await this.row(org);
    const now = new Date();
    const [channels, accounts, usage] = await Promise.all([
      this.prisma.db.socialBufferChannel.findMany({
        where: { organizationId: org },
        orderBy: [{ authorized: 'desc' }, { name: 'asc' }],
      }),
      this.prisma.db.socialAccount.findMany({
        where: { organizationId: org, platform: { in: BUFFER_PLATFORMS } },
        orderBy: { name: 'asc' },
      }),
      bufferUsage(this.prisma.db, i, org, now),
    ]);
    const names = new Map(accounts.map((a) => [a.id, a.name]));
    const limits = bufferLimits(i?.limits ?? {});
    const effective = i ? integrationLimits(i) : limits;
    const days = i?.keyExpiresAt
      ? Math.ceil((i.keyExpiresAt.getTime() - now.getTime()) / 86_400_000)
      : null;
    const status = (i?.status ?? 'not_configured') as SocialBufferView['status'];
    const blocked = Boolean(i?.blockedUntil && i.blockedUntil > now);
    const health: SocialBufferView['health'] =
      !i?.apiKeyEnc || status === 'invalid_key' || status === 'expired' || status === 'error'
        ? 'red'
        : !i.enabled || i.paused || blocked || (days !== null && days <= 14) || usage.level !== 'ok'
          ? 'amber'
          : 'green';
    return {
      configured: Boolean(i?.apiKeyEnc),
      enabled: i?.enabled ?? false,
      keyHint: i?.keyHint ?? null,
      keyExpiresAt: i?.keyExpiresAt?.toISOString() ?? null,
      keyExpiresInDays: days,
      bufferAccountName: i?.bufferAccountName ?? null,
      bufferOrgId: i?.bufferOrgId ?? null,
      bufferOrgName: i?.bufferOrgName ?? null,
      status,
      health,
      statusMessage: i?.statusMessage ?? null,
      lastTestedAt: i?.lastTestedAt?.toISOString() ?? null,
      channelsFetchedAt: i?.channelsFetchedAt?.toISOString() ?? null,
      paused: i?.paused ?? false,
      pausedReason: i?.pausedReason ?? null,
      blockedUntil: blocked ? (i?.blockedUntil?.toISOString() ?? null) : null,
      blockedReason: blocked ? (i?.blockedReason ?? null) : null,
      limits,
      effectiveLimits: effective,
      freePlanProtection: i?.freePlanProtection ?? true,
      channels: channels.map((c): SocialBufferChannelView => ({
        id: c.id,
        channelId: c.channelId,
        service: c.service,
        platform: bufferPlatformOf(c.service),
        name: c.name,
        displayName: c.displayName,
        avatar: c.avatar,
        isDisconnected: c.isDisconnected,
        isLocked: c.isLocked,
        isQueuePaused: c.isQueuePaused,
        authorized: c.authorized,
        accountId: c.accountId,
        accountName: c.accountId ? (names.get(c.accountId) ?? null) : null,
        allowedUserIds: c.allowedUserIds,
        boards: channelBoards(c.boards),
        defaultBoardId: c.defaultBoardId,
        remotePending: c.remotePending,
        fetchedAt: c.fetchedAt.toISOString(),
      })),
      accounts: accounts.map((a) => ({
        id: a.id,
        platform: a.platform as BufferPlatform,
        name: a.name,
        handle: a.handle,
        pictureUrl: a.pictureUrl,
        publishVia: a.publishVia === 'buffer' ? ('buffer' as const) : ('direct' as const),
        hasDirectToken: Boolean(a.credentialsEnc),
      })),
      usage,
      version: i?.version ?? 0,
      can: this.can(actor),
    };
  }

  /** Account and organizations for a key, without saving anything (a pasted key) or with it. */
  async test(
    actor: StaffActor,
    body: z.output<typeof socialBufferTestSchema>,
  ): Promise<SocialBufferTestView> {
    this.manager(actor);
    const org = actor.organizationId;
    const i = await this.row(org);
    const saved = !body.apiKey;
    const key =
      body.apiKey ??
      (i?.apiKeyEnc ? decryptBufferKey(this.social.deps.keyring, i.apiKeyEnc) : null);
    if (!key)
      throw Problem.validation([{ path: 'apiKey', message: 'Paste the Buffer API key first.' }]);
    const client = bufferClient(this.social.deps, org, key, null, saved && Boolean(i));
    const now = new Date();
    try {
      const account = await client.account();
      if (saved && i)
        await this.prisma.db.socialBufferIntegration.update({
          where: { organizationId: org },
          data: {
            status: 'connected',
            statusMessage: null,
            lastTestedAt: now,
            bufferAccountId: account.id,
            bufferAccountName: account.name ?? account.email,
          },
        });
      await this.record(actor, 'social_buffer.tested', null, { ok: true, savedKey: saved });
      return {
        ok: true,
        message: account.organizations.length
          ? `Connected as ${account.name ?? account.email ?? 'your Buffer account'}.`
          : 'The key works, but the Buffer account has no organization.',
        accountName: account.name ?? account.email,
        organizations: account.organizations,
      };
    } catch (e) {
      const message = e instanceof BufferError ? e.message : 'Buffer could not be reached.';
      if (saved && i && e instanceof BufferError && e.kind === 'unauthorized')
        await this.prisma.db.socialBufferIntegration.update({
          where: { organizationId: org },
          data: { status: 'invalid_key', statusMessage: message, lastTestedAt: now },
        });
      await this.record(actor, 'social_buffer.tested', null, {
        ok: false,
        savedKey: saved,
        kind: e instanceof BufferError ? e.kind : 'unknown',
      });
      return { ok: false, message, accountName: null, organizations: [] };
    }
  }

  /** Save Settings: switch, key (tested before it is kept), organization, limits, protection. */
  async save(
    actor: StaffActor,
    body: z.output<typeof socialBufferSettingsSchema>,
  ): Promise<SocialBufferView> {
    this.manager(actor);
    const org = actor.organizationId;
    const i = await this.row(org);
    if (i && body.version !== undefined && body.version !== i.version) throw Problem.conflict();
    if (!i?.apiKeyEnc && !body.apiKey && body.enabled)
      throw Problem.validation([{ path: 'apiKey', message: 'Paste the Buffer API key.' }]);
    const now = new Date();
    let account: {
      id: string;
      name: string | null;
      organizations: { id: string; name: string }[];
    } | null = null;
    if (body.apiKey) {
      try {
        const a = await bufferClient(this.social.deps, org, body.apiKey, null, false).account();
        account = { id: a.id, name: a.name ?? a.email, organizations: a.organizations };
      } catch (e) {
        throw Problem.validation([
          {
            path: 'apiKey',
            message:
              e instanceof BufferError
                ? e.message
                : 'Buffer could not be reached; the key was not saved.',
          },
        ]);
      }
    }
    const orgs = account?.organizations ?? null;
    let bufferOrgId = body.bufferOrgId ?? i?.bufferOrgId ?? null;
    if (orgs) {
      if (!bufferOrgId || !orgs.some((o) => o.id === bufferOrgId))
        bufferOrgId = orgs.length === 1 ? (orgs[0]?.id ?? null) : null;
      if (!bufferOrgId && orgs.length > 1)
        throw Problem.validation([
          {
            path: 'bufferOrgId',
            message: 'Choose the Buffer organization (Test Connection lists them).',
          },
        ]);
      if (!orgs.length)
        throw Problem.validation([
          { path: 'apiKey', message: 'This Buffer account has no organization.' },
        ]);
    }
    const orgName = orgs?.find((o) => o.id === bufferOrgId)?.name;
    const orgChanged = Boolean(i?.bufferOrgId && bufferOrgId && i.bufferOrgId !== bufferOrgId);
    const keyEnc = body.apiKey
      ? encryptBufferKey(this.social.deps.keyring, body.apiKey)
      : undefined;
    const data = {
      enabled: body.enabled,
      keyExpiresAt: body.keyExpiresAt ? new Date(body.keyExpiresAt) : null,
      bufferOrgId,
      limits: body.limits,
      freePlanProtection: body.freePlanProtection,
      updatedBy: actor.userId,
      ...(keyEnc
        ? {
            apiKeyEnc: keyEnc,
            keyHint: body.apiKey?.slice(-4) ?? null,
            status: 'connected',
            statusMessage: null,
            lastTestedAt: now,
            bufferAccountId: account?.id ?? null,
            bufferAccountName: account?.name ?? null,
            ...(orgName ? { bufferOrgName: orgName } : {}),
            // A new key's own allowance; the old one's report no longer applies.
            providerLimits: {},
            blockedUntil: null,
            blockedReason: null,
          }
        : {}),
      ...(body.keyExpiresAt && new Date(body.keyExpiresAt) <= now
        ? { status: 'expired', statusMessage: 'The Buffer API key has expired.' }
        : {}),
    };
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialBufferIntegration.upsert({
        where: { organizationId: org },
        create: { organizationId: org, ...data },
        update: { ...data, version: { increment: 1 } },
      });
      // Another Buffer organization has other channels: the old ones stop being used.
      if (orgChanged)
        await tx.socialBufferChannel.updateMany({
          where: { organizationId: org },
          data: { authorized: false, isDisconnected: true },
        });
      await this.audit.recordIn(tx, {
        organizationId: org,
        actorId: actor.userId,
        action: keyEnc && i?.apiKeyEnc ? 'social_buffer.key_rotated' : 'social_buffer.saved',
        entityType: 'social_buffer_integration',
        entityId: null,
        metadata: {
          enabled: body.enabled,
          keyChanged: Boolean(keyEnc),
          keyExpiresAt: body.keyExpiresAt,
          freePlanProtection: body.freePlanProtection,
          limits: body.limits,
          orgChanged,
        },
      });
    });
    // After a new key, the accounts are fetched straight away (Fetch Connected Accounts).
    if (keyEnc && bufferOrgId) {
      const fresh = await this.row(org);
      if (fresh && body.apiKey)
        try {
          await refreshChannels(this.social.deps, fresh, body.apiKey, now, true);
        } catch {
          // Shown on the card; the key is saved and Fetch Connected Accounts tries again.
        }
    }
    return this.view(actor);
  }

  /** Fetch Connected Accounts / Refresh Account. */
  /**
   * Check Connection for an account that publishes through Buffer: Buffer, not a direct
   * sign-in, is what must work. Reads the channel list once (one essential request) and says
   * whether Buffer still reaches the account; the answer is kept on the account like any check.
   */
  async checkAccount(
    actor: StaffActor,
    accountId: string,
  ): Promise<{ ok: boolean; message: string }> {
    this.manager(actor);
    const org = actor.organizationId;
    const i = await this.row(org);
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId, organizationId: org },
      select: { platform: true },
    });
    const platform: BufferPlatform =
      account && isBufferPlatform(account.platform) ? account.platform : 'x';
    const label = BUFFER_PLATFORM_LABEL[platform];
    let problem: string | null = null;
    if (!i?.apiKeyEnc || !i.enabled)
      problem =
        'This account publishes through Buffer, but Buffer is not set up or is switched off.';
    else if (i.status === 'invalid_key' || i.status === 'expired')
      problem =
        'Buffer refused the API key. Save a new key in Settings > Social media > Publishing through Buffer.';
    else if (!i.bufferOrgId) problem = 'Choose the Buffer organization and save.';
    else {
      try {
        await refreshChannels(
          this.social.deps,
          i,
          decryptBufferKey(this.social.deps.keyring, i.apiKeyEnc),
          new Date(),
          true,
        );
      } catch (e) {
        if (!(e instanceof BufferError)) throw e;
        if (e.kind === 'unauthorized')
          await this.prisma.db.socialBufferIntegration.update({
            where: { organizationId: org },
            data: { status: 'invalid_key', statusMessage: e.message },
          });
        problem = e.message;
      }
      if (!problem) {
        const c = await this.prisma.db.socialBufferChannel.findFirst({
          where: { organizationId: org, accountId },
        });
        problem = !c
          ? 'Link this account to its channel in Settings > Social media > Publishing through Buffer.'
          : c.isDisconnected
            ? 'Buffer says the account is disconnected. Reconnect it in Buffer, then check again.'
            : c.isLocked
              ? 'Buffer has locked this channel. Open Buffer to unlock it.'
              : !c.authorized
                ? 'This channel is not allowed in Settings > Social media > Publishing through Buffer.'
                : platform === 'pinterest' && !c.defaultBoardId
                  ? 'Choose the board Pins go to in Settings > Social media > Publishing through Buffer.'
                  : null;
      }
    }
    const now = new Date();
    await this.prisma.db.socialAccount.update({
      where: { id: accountId },
      data: problem
        ? { lastError: problem, lastErrorAt: now }
        : { lastError: null, lastErrorAt: null, verifiedAt: now },
    });
    await this.audit.record({
      organizationId: org,
      actorId: actor.userId,
      action: 'social_account.verified',
      entityType: 'social_account',
      entityId: accountId,
      metadata: { platform: account?.platform, via: 'buffer', ok: !problem },
    });
    return problem
      ? { ok: false, message: problem }
      : { ok: true, message: `Connected: Buffer reaches this ${label} account.` };
  }

  async fetchChannels(actor: StaffActor): Promise<SocialBufferView> {
    this.manager(actor);
    const org = actor.organizationId;
    const i = await this.row(org);
    if (!i?.apiKeyEnc) throw Problem.notConfigured('Save the Buffer API key first.');
    if (!i.bufferOrgId)
      throw Problem.validation([
        { path: 'bufferOrgId', message: 'Choose the Buffer organization and save.' },
      ]);
    try {
      const n = await refreshChannels(
        this.social.deps,
        i,
        decryptBufferKey(this.social.deps.keyring, i.apiKeyEnc),
        new Date(),
        true,
      );
      await this.record(actor, 'social_buffer.channels_fetched', null, { channels: n });
    } catch (e) {
      if (e instanceof BufferError) {
        if (e.kind === 'unauthorized')
          await this.prisma.db.socialBufferIntegration.update({
            where: { organizationId: org },
            data: { status: 'invalid_key', statusMessage: e.message },
          });
        throw Problem.validation([{ path: 'channels', message: e.message }]);
      }
      throw e;
    }
    return this.view(actor);
  }

  /**
   * Chooses a channel for the CRM: linked to an account of its platform already in Social media,
   * or as a new account that publishes through Buffer. Taking the choice back leaves the account's posts
   * waiting for review; they never go out another way by themselves.
   */
  async setChannel(
    actor: StaffActor,
    id: string,
    body: z.output<typeof socialBufferChannelSchema>,
  ): Promise<SocialBufferView> {
    this.manager(actor);
    const org = actor.organizationId;
    const c = await this.prisma.db.socialBufferChannel.findFirst({
      where: { id, organizationId: org },
    });
    if (!c) throw Problem.notFound();
    const platform = bufferPlatformOf(c.service);
    if (!platform)
      throw Problem.validation([
        {
          path: 'authorized',
          message:
            'Only X, TikTok and Pinterest channels publish through Buffer in the CRM; other platforms keep their own connection.',
        },
      ]);
    if (body.authorized && (c.isDisconnected || c.isLocked))
      throw Problem.validation([
        { path: 'authorized', message: 'Reconnect this channel in Buffer first.' },
      ]);
    if (body.defaultBoardId && !channelBoards(c.boards).some((b) => b.id === body.defaultBoardId))
      throw Problem.validation([
        { path: 'defaultBoardId', message: 'Choose one of the boards of this account.' },
      ]);
    if (body.allowedUserIds.length) {
      const n = await this.prisma.db.user.count({
        where: { id: { in: body.allowedUserIds }, organizationId: org, deletedAt: null },
      });
      if (n !== new Set(body.allowedUserIds).size)
        throw Problem.validation([
          { path: 'allowedUserIds', message: 'One of the people is gone.' },
        ]);
    }
    await this.prisma.db.$transaction(async (tx) => {
      let accountId = c.accountId;
      if (body.authorized) {
        if (body.accountId && body.accountId !== c.accountId) {
          const a = await tx.socialAccount.findFirst({
            where: { id: body.accountId, organizationId: org, platform },
          });
          if (!a)
            throw Problem.validation([
              {
                path: 'accountId',
                message: `Choose a CRM account of ${BUFFER_PLATFORM_LABEL[platform]}.`,
              },
            ]);
          const taken = await tx.socialBufferChannel.findFirst({
            where: { accountId: a.id, id: { not: c.id } },
          });
          if (taken)
            throw Problem.validation([
              {
                path: 'accountId',
                message: 'That account is already linked to another Buffer channel.',
              },
            ]);
          accountId = a.id;
          await tx.socialAccount.update({
            where: { id: a.id },
            data: { publishVia: 'buffer', pictureUrl: a.pictureUrl ?? c.avatar },
          });
        } else if (!accountId) {
          const a = await tx.socialAccount.upsert({
            where: {
              organizationId_platform_externalId: {
                organizationId: org,
                platform,
                externalId: `buffer:${c.channelId}`,
              },
            },
            create: {
              organizationId: org,
              platform,
              externalId: `buffer:${c.channelId}`,
              name: c.displayName ?? c.name,
              handle: c.name,
              pictureUrl: c.avatar,
              publishVia: 'buffer',
              connectedBy: actor.userId,
            },
            update: {
              enabled: true,
              publishVia: 'buffer',
              pictureUrl: c.avatar,
              name: c.displayName ?? c.name,
            },
          });
          accountId = a.id;
        } else {
          await tx.socialAccount.update({
            where: { id: accountId },
            data: { publishVia: 'buffer', enabled: true },
          });
        }
      }
      await tx.socialBufferChannel.update({
        where: { id: c.id },
        data: {
          authorized: body.authorized,
          accountId: body.authorized ? accountId : c.accountId,
          allowedUserIds: body.allowedUserIds,
          ...(body.defaultBoardId !== undefined ? { defaultBoardId: body.defaultBoardId } : {}),
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: org,
        actorId: actor.userId,
        action: body.authorized
          ? 'social_buffer.channel_authorized'
          : 'social_buffer.channel_removed',
        entityType: 'social_buffer_channel',
        entityId: c.id,
        metadata: {
          channelId: c.channelId,
          name: c.name,
          accountId,
          restrictedTo: body.allowedUserIds.length,
          platform,
          defaultBoardId: body.defaultBoardId,
        },
      });
    });
    return this.view(actor);
  }

  /**
   * Publishing provider for one X account: Buffer (the default once configured) or X's own API.
   * Never both: switching is refused while posts sit in Buffer's queue, and posts waiting in the
   * CRM's queue go back to the account's new route.
   */
  async setProvider(
    actor: StaffActor,
    accountId: string,
    publishVia: 'direct' | 'buffer',
  ): Promise<SocialBufferView> {
    this.manager(actor);
    const org = actor.organizationId;
    const a = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId, organizationId: org },
    });
    if (!a) throw Problem.notFound();
    if (a.platform !== 'x')
      throw Problem.validation([
        { path: 'publishVia', message: 'Only X accounts have a choice of route.' },
      ]);
    if (publishVia === 'direct' && !a.credentialsEnc)
      throw Problem.validation([
        {
          path: 'publishVia',
          message: 'This account has no X API connection; connect it with X first.',
        },
      ]);
    if (publishVia === 'buffer') {
      const c = await this.prisma.db.socialBufferChannel.findFirst({
        where: { organizationId: org, accountId, authorized: true },
      });
      if (!c)
        throw Problem.validation([
          { path: 'publishVia', message: 'Link a Buffer X channel to this account first.' },
        ]);
    }
    if (a.publishVia === publishVia) return this.view(actor);
    const inBuffer = await this.prisma.db.socialBufferJob.count({
      where: { accountId, status: { in: ['scheduled', 'publishing'] } },
    });
    if (inBuffer)
      throw Problem.conflict(
        `${String(inBuffer)} post(s) of this account are already in Buffer's queue. Cancel them in the Buffer queue first, so nothing is published twice.`,
      );
    await this.prisma.db.$transaction(async (tx) => {
      // The other way's old error (a missing direct sign-in, say) no longer applies.
      await tx.socialAccount.update({
        where: { id: accountId },
        data: { publishVia, lastError: null, lastErrorAt: null },
      });
      if (publishVia === 'direct')
        // Not sent yet: the job ends and the post target waits for the direct sweep instead.
        await tx.socialBufferJob.updateMany({
          where: { accountId, status: { notIn: ['published', 'failed', 'cancelled'] } },
          data: { status: 'cancelled', note: 'The account now publishes with X’s own API.' },
        });
      await this.audit.recordIn(tx, {
        organizationId: org,
        actorId: actor.userId,
        action: 'social_account.provider_changed',
        entityType: 'social_account',
        entityId: accountId,
        metadata: { from: a.publishVia, to: publishVia },
      });
    });
    // A cancelled job keeps its target unique; it is removed so the direct route is clean.
    if (publishVia === 'direct')
      await this.prisma.db.socialBufferJob.deleteMany({
        where: {
          accountId,
          status: 'cancelled',
          bufferPostId: null,
          target: { status: 'pending' },
        },
      });
    return this.view(actor);
  }

  async pause(
    actor: StaffActor,
    paused: boolean,
    body: z.output<typeof socialBufferPauseSchema>,
  ): Promise<SocialBufferView> {
    this.manager(actor);
    const i = await this.row(actor.organizationId);
    if (!i) throw Problem.notConfigured('Buffer is not set up.');
    await this.prisma.db.socialBufferIntegration.update({
      where: { organizationId: actor.organizationId },
      data: { paused, pausedReason: paused ? body.reason : null, version: { increment: 1 } },
    });
    await this.record(actor, paused ? 'social_buffer.paused' : 'social_buffer.resumed', null, {
      reason: body.reason,
    });
    return this.view(actor);
  }

  /**
   * Disconnect: the key is deleted and Buffer is switched off. Posts already in Buffer's queue
   * stay there (Buffer still publishes them); posts the CRM still holds wait, and an
   * administrator chooses for each X account whether it publishes another way.
   */
  async disconnect(actor: StaffActor): Promise<SocialBufferView> {
    this.manager(actor);
    const org = actor.organizationId;
    const i = await this.row(org);
    if (!i) return this.view(actor);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.socialBufferIntegration.update({
        where: { organizationId: org },
        data: {
          enabled: false,
          apiKeyEnc: null,
          keyHint: null,
          status: 'not_configured',
          statusMessage: null,
          providerLimits: {},
          blockedUntil: null,
          blockedReason: null,
          version: { increment: 1 },
        },
      });
      await tx.socialBufferChannel.updateMany({
        where: { organizationId: org },
        data: { authorized: false },
      });
      await this.audit.recordIn(tx, {
        organizationId: org,
        actorId: actor.userId,
        action: 'social_buffer.disconnected',
        entityType: 'social_buffer_integration',
        entityId: null,
        metadata: {},
      });
    });
    return this.view(actor);
  }

  async jobs(
    actor: StaffActor,
    q: z.output<typeof socialBufferJobsQuerySchema>,
  ): Promise<SocialBufferJobsView> {
    this.reader(actor);
    const org = actor.organizationId;
    const statuses =
      q.status === 'open'
        ? OPEN
        : q.status === 'problems'
          ? PROBLEMS
          : q.status === 'all'
            ? null
            : [q.status];
    const where: Prisma.SocialBufferJobWhereInput = {
      organizationId: org,
      ...(statuses ? { status: { in: statuses } } : {}),
      ...(q.from || q.to
        ? {
            dueAt: {
              ...(q.from ? { gte: new Date(q.from) } : {}),
              ...(q.to ? { lt: new Date(q.to) } : {}),
            },
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.socialBufferJob.findMany({
        where,
        orderBy:
          q.status === 'all' || q.status === 'published' || q.status === 'failed'
            ? { updatedAt: 'desc' }
            : { dueAt: 'asc' },
        skip: (q.page - 1) * PAGE,
        take: PAGE,
        include: {
          target: {
            select: {
              platform: true,
              imageKey: true,
              extraImageKeys: true,
              videoKey: true,
              account: { select: { name: true } },
              post: { select: { brief: true } },
            },
          },
        },
      }),
      this.prisma.db.socialBufferJob.count({ where }),
    ]);
    const jobs = rows.map((j): SocialBufferJobView => ({
      id: j.id,
      postId: j.postId,
      title: j.target.post.brief,
      accountId: j.accountId,
      accountName: j.target.account.name,
      platform: j.target.platform as BufferPlatform,
      status: j.status as BufferStatus,
      mode: j.mode as SocialBufferJobView['mode'],
      dueAt: j.dueAt.toISOString(),
      bufferDueAt: j.bufferDueAt?.toISOString() ?? null,
      text: j.text,
      thread: j.thread,
      media: j.target.videoKey ? 1 : (j.target.imageKey ? 1 : 0) + j.target.extraImageKeys.length,
      bufferPostId: j.bufferPostId,
      externalUrl: j.externalUrl,
      attempts: j.attempts,
      note: j.note,
      delayed: j.delayed,
      lastError: j.lastError,
      errorCode: j.errorCode,
      submittedAt: j.submittedAt?.toISOString() ?? null,
      publishedAt: j.publishedAt?.toISOString() ?? null,
      updatedAt: j.updatedAt.toISOString(),
      version: j.version,
    }));
    // The calendar shows what the CRM still holds too: drafts, posts waiting for approval and
    // approved posts beyond the lookahead, on accounts that publish through Buffer.
    const upcoming =
      q.status === 'open' || q.from
        ? await this.prisma.db.socialPostTarget.findMany({
            where: {
              organizationId: org,
              platform: { in: BUFFER_PLATFORMS },
              status: 'pending',
              bufferJob: null,
              account: { publishVia: 'buffer' },
              post: {
                status: { in: ['generating', 'awaiting_approval', 'scheduled'] },
                ...(q.from || q.to
                  ? {
                      scheduledFor: {
                        ...(q.from ? { gte: new Date(q.from) } : {}),
                        ...(q.to ? { lt: new Date(q.to) } : {}),
                      },
                    }
                  : {}),
              },
            },
            include: {
              post: { select: { id: true, brief: true, status: true, scheduledFor: true } },
              account: { select: { name: true } },
            },
            orderBy: { post: { scheduledFor: 'asc' } },
            take: 100,
          })
        : [];
    return {
      jobs,
      upcoming: upcoming.map((t) => ({
        postId: t.post.id,
        title: t.post.brief,
        accountName: t.account.name,
        status:
          t.post.status === 'generating'
            ? 'draft'
            : t.post.status === 'awaiting_approval'
              ? 'pending_approval'
              : 'approved',
        dueAt: t.post.scheduledFor.toISOString(),
      })),
      total,
      page: q.page,
    };
  }

  async action(
    actor: StaffActor,
    id: string,
    body: z.output<typeof socialBufferJobActionSchema>,
  ): Promise<void> {
    const c = this.can(actor);
    if (!c.approve && !c.manage) throw Problem.forbidden();
    if (body.action === 'edit' && body.text === undefined && !body.dueAt)
      throw Problem.validation([{ path: 'text', message: 'Change the text or the time.' }]);
    try {
      await applyBufferJobAction(this.social.deps, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        jobId: id,
        action: body.action,
        version: body.version,
        ...(body.text !== undefined ? { text: body.text } : {}),
        ...(body.dueAt ? { dueAt: body.dueAt } : {}),
      });
    } catch (e) {
      if (e instanceof BufferActionError) {
        if (e.kind === 'not_found') throw Problem.notFound(e.message);
        if (e.kind === 'conflict') throw Problem.conflict(e.message);
        throw Problem.validation([
          { path: body.action === 'edit' ? 'text' : 'action', message: e.message },
        ]);
      }
      throw e;
    }
  }

  /**
   * Consultants publish only through the Buffer channels they are allowed on (empty list = everyone
   * who may create posts). People who approve or manage are never restricted.
   */
  async assertMayPublish(actor: StaffActor, accountIds: string[]): Promise<void> {
    const c = this.can(actor);
    if (c.manage || c.approve || !accountIds.length) return;
    const restricted = await this.prisma.db.socialBufferChannel.findMany({
      where: {
        organizationId: actor.organizationId,
        accountId: { in: accountIds },
        authorized: true,
        NOT: { allowedUserIds: { isEmpty: true } },
      },
      select: { allowedUserIds: true, name: true },
    });
    const blocked = restricted.filter((r) => !r.allowedUserIds.includes(actor.userId));
    if (blocked.length)
      throw Problem.validation([
        {
          path: 'accountIds',
          message: `You are not assigned to publish on ${blocked.map((b) => b.name).join(', ')}.`,
        },
      ]);
  }
}
