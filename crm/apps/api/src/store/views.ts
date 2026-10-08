import type { Licence, Order, Payment, PortalAccount, Product } from '@flydesk/db';
import type {
  ClientRef,
  CryptoNetwork,
  LicenceSource,
  LicenceView,
  OrderView,
  PaymentView,
} from '@flydesk/shared';
import { explorerTxUrl } from '@flydesk/store';

export function paymentView(p: Payment): PaymentView {
  const network = p.network as CryptoNetwork;
  return {
    id: p.id,
    network,
    asset: p.asset,
    address: p.address,
    txHash: p.txHash,
    explorerUrl: p.txHash ? explorerTxUrl(network, p.txHash) : null,
    amountMinor: p.amountMinor,
    receivedMinor: p.receivedMinor,
    status: p.status,
    checkNote: p.checkNote,
    autoChecking: p.status === 'checking' && p.nextCheckAt !== null,
    hasReceipt: Boolean(p.receiptKey),
    createdAt: p.createdAt.toISOString(),
    verifiedBy: p.verifiedBy === 'chain' || p.verifiedBy === 'staff' ? p.verifiedBy : null,
    verifiedAt: p.verifiedAt?.toISOString() ?? null,
    rejectReason: p.rejectReason,
  };
}

export function orderView(o: Order & { product: Product; payments: Payment[] }): OrderView {
  return {
    id: o.id,
    product: { id: o.product.id, name: o.product.name, model: o.product.model },
    period: o.period,
    amountMinor: o.amountMinor,
    currency: o.currency,
    status: o.status,
    createdAt: o.createdAt.toISOString(),
    paidAt: o.paidAt?.toISOString() ?? null,
    licenceId: o.licenceId,
    payments: [...o.payments]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(paymentView),
  };
}

export function clientRef(a: PortalAccount): ClientRef {
  return { id: a.id, displayName: a.displayName, email: a.email, phone: a.phoneE164 };
}

/** The status a licence really has now (the nightly job may not have caught up yet). */
export function liveStatus(l: Licence, now = new Date()): Licence['status'] {
  return l.status === 'active' && l.expiresAt && l.expiresAt <= now ? 'expired' : l.status;
}

export function licenceView(l: Licence & { product: Product }, key: string | null): LicenceView {
  return {
    id: l.id,
    product: {
      id: l.product.id,
      slug: l.product.slug,
      name: l.product.name,
      model: l.product.model,
    },
    key,
    keyPrefix: l.keyPrefix,
    legacy: l.legacy,
    period: l.period,
    source: l.source as LicenceSource,
    status: liveStatus(l),
    startsAt: l.startsAt.toISOString(),
    expiresAt: l.expiresAt?.toISOString() ?? null,
    accountLogin: l.accountLogin,
  };
}
