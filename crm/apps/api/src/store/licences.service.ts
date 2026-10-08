import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import type { LicenceView, PlanPeriod, StaffLicenceView } from '@flydesk/shared';
import { grantLicence, LICENCE_KEY_CONTEXT } from '@flydesk/store';
import { AuditService } from '../audit/audit.service.js';
import type { PortalActor, StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ClientScope } from './client-scope.js';
import { clientRef, licenceView } from './views.js';

export type LicenceFilter = 'active' | 'expired' | 'revoked' | 'all';

/** Licence keys: clients copy theirs; staff see only the first characters (ADR 0031). */
@Injectable()
export class LicencesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly scope: ClientScope,
  ) {}

  private key(enc: Uint8Array | null): string | null {
    return enc ? this.crypto.decrypt(enc, LICENCE_KEY_CONTEXT) : null;
  }

  async mine(client: PortalActor): Promise<LicenceView[]> {
    const rows = await this.prisma.db.licence.findMany({
      where: { portalAccountId: client.portalAccountId },
      include: { product: true },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    });
    return rows.map((l) => licenceView(l, this.key(l.keyEnc)));
  }

  /** The client's own key for an EA, for the install guide. */
  async keyFor(client: PortalActor, productId: string): Promise<string | null> {
    const l = await this.prisma.db.licence.findFirst({
      where: {
        portalAccountId: client.portalAccountId,
        productId,
        status: 'active',
        keyEnc: { not: null },
      },
      orderBy: { createdAt: 'desc' },
    });
    return l ? this.key(l.keyEnc) : null;
  }

  async list(
    actor: StaffActor,
    filter: LicenceFilter,
    search: string,
  ): Promise<StaffLicenceView[]> {
    const clients = await this.scope.where(actor, 'license.read');
    const now = new Date();
    const q = search.trim();
    const where: Prisma.LicenceWhereInput = {
      organizationId: actor.organizationId,
      portalAccount: clients,
      ...(filter === 'active'
        ? { status: 'active', OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }
        : filter === 'expired'
          ? {
              OR: [{ status: 'expired' }, { status: 'active', expiresAt: { lte: now } }],
            }
          : filter === 'revoked'
            ? { status: 'revoked' }
            : {}),
      ...(q
        ? {
            AND: [
              {
                OR: [
                  { keyPrefix: { startsWith: q.toUpperCase() } },
                  { accountLogin: q },
                  { portalAccount: { email: { contains: q, mode: 'insensitive' } } },
                  { portalAccount: { displayName: { contains: q, mode: 'insensitive' } } },
                  { portalAccount: { phoneE164: { contains: q } } },
                ],
              },
            ],
          }
        : {}),
    };
    const rows = await this.prisma.db.licence.findMany({
      where,
      include: { product: true, portalAccount: true },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    const ids = [...new Set(rows.map((r) => r.issuedById).filter((x): x is string => !!x))];
    const users = ids.length
      ? await this.prisma.db.user.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            displayName: true,
            roles: { select: { role: { select: { level: true } } } },
          },
        })
      : [];
    const names = new Map(
      users.map((u) => [
        u.id,
        actor.level !== 0 && u.roles.some((r) => r.role.level === 0) ? 'Management' : u.displayName,
      ]),
    );
    return rows.map((l) => {
      const { key: _key, ...view } = licenceView(l, null);
      return {
        ...view,
        client: clientRef(l.portalAccount),
        issuedByName: l.issuedById ? (names.get(l.issuedById) ?? 'Management') : null,
        revokeReason: l.revokeReason,
        lastCheckAt: l.lastCheckAt?.toISOString() ?? null,
      };
    });
  }

  /** A licence given by staff (a gift, a correction or a sale paid outside the portal). */
  async issue(
    actor: StaffActor,
    input: { portalAccountId: string; productId: string; period: PlanPeriod },
  ): Promise<{ id: string }> {
    await this.scope.assert(actor, 'license.issue', input.portalAccountId);
    const product = await this.prisma.db.product.findFirst({
      where: { id: input.productId, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!product) throw Problem.notFound();
    return this.prisma.db.$transaction(async (tx) => {
      const r = await grantLicence(tx, this.crypto.keyring, {
        organizationId: actor.organizationId,
        portalAccountId: input.portalAccountId,
        productId: product.id,
        period: input.period,
        source: 'manual',
        issuedById: actor.userId,
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: r.extended ? 'store.licence_extended' : 'store.licence_issued',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'licence',
        entityId: r.licenceId,
        diff: { ...input, source: 'manual' },
      });
      return { id: r.licenceId };
    });
  }

  async revoke(actor: StaffActor, id: string, reason: string): Promise<void> {
    const l = await this.load(actor, id, 'license.revoke');
    if (l.status === 'revoked') throw Problem.conflict('This licence is already cancelled.');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.licence.update({
        where: { id },
        data: {
          status: 'revoked',
          revokedAt: new Date(),
          revokedById: actor.userId,
          revokeReason: reason,
        },
      });
      // An EA running on our server for this licence stops at the agent's next poll.
      await tx.tradingAccount.updateMany({
        where: { licenceId: id, setupStatus: { in: ['queued', 'installing', 'running'] } },
        data: { setupStatus: 'stopping', setupNote: 'The licence was cancelled.' },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.licence_revoked',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'licence',
        entityId: id,
        diff: { reason },
      });
    });
  }

  /** Frees the licence from its MT5 account so the client can use it on another one. */
  async release(actor: StaffActor, id: string): Promise<void> {
    const l = await this.load(actor, id, 'license.issue');
    if (l.source === 'ib')
      throw Problem.conflict('A free IB licence belongs to its MT5 account and cannot be moved.');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.licence.update({ where: { id }, data: { accountLogin: null } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.licence_released',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'licence',
        entityId: id,
        diff: { from: l.accountLogin },
      });
    });
  }

  private async load(actor: StaffActor, id: string, key: 'license.revoke' | 'license.issue') {
    const l = await this.prisma.db.licence.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!l) throw Problem.notFound();
    await this.scope.assert(actor, key, l.portalAccountId);
    return l;
  }
}
