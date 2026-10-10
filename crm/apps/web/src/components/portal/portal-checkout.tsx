'use client';

import { NETWORK_LABELS, type OrderView, type PaymentView, type WalletView } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Copy, ExternalLink, Loader2, Wallet } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import QRCode from 'qrcode';
import { type SyntheticEvent, useEffect, useState } from 'react';
import { ApiError, upload } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMoney, usdtAmount } from '@/lib/money';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Field, Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Icon3D } from './icon-3d';
import { portalApi, QueryState } from './portal-shell';

export function CopyButton({ value, label }: { value: string; label: string }) {
  const tc = useTranslations('common');
  const notify = useToast();
  return (
    <Button
      variant="secondary"
      size="sm"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          notify(tc('copied'));
        });
      }}
    >
      <Copy className="size-4" aria-hidden />
      {tc('copy')}
    </Button>
  );
}

function Qr({ value, label }: { value: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void QRCode.toDataURL(value, { width: 220, margin: 1 }).then((url) => {
      if (live) setSrc(url);
    });
    return () => {
      live = false;
    };
  }, [value]);
  return src ? (
    <img src={src} alt={label} width={220} height={220} className="rounded-lg bg-white p-2" />
  ) : (
    <div className="size-[220px] rounded-lg bg-surface2" aria-hidden />
  );
}

export function PaymentStatus({ p }: { p: PaymentView }) {
  const t = useTranslations('checkout');
  const money = useMoney();
  const { dateTime } = useDates();
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-line p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">
          {NETWORK_LABELS[p.network]} · {money(p.amountMinor)}
        </span>
        <Badge
          tone={
            p.status === 'confirmed' ? 'success' : p.status === 'rejected' ? 'danger' : 'warning'
          }
        >
          {p.status === 'checking' && p.autoChecking ? (
            <Loader2 className="me-1 size-3 animate-spin" aria-hidden />
          ) : null}
          {t(`status.${p.status === 'checking' && !p.autoChecking ? 'review' : p.status}`)}
        </Badge>
      </div>
      <span className="text-xs text-muted">{dateTime(p.createdAt)}</span>
      {p.txHash ? (
        <span className="flex flex-wrap items-center gap-1 text-xs break-all" dir="ltr">
          {p.txHash}
          {p.explorerUrl ? (
            <a
              href={p.explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-link"
            >
              {t('explorer')}
              <ExternalLink className="size-3" aria-hidden />
            </a>
          ) : null}
        </span>
      ) : null}
      {p.status === 'checking' && p.checkNote ? <p className="text-muted">{p.checkNote}</p> : null}
      {p.status === 'rejected' && p.rejectReason ? (
        <p className="text-danger">{p.rejectReason}</p>
      ) : null}
      {p.hasReceipt ? (
        <a
          href={`/api/v1/portal/store/payments/${p.id}/receipt`}
          target="_blank"
          rel="noopener"
          className="text-xs text-link"
        >
          {t('viewReceipt')}
        </a>
      ) : null}
    </div>
  );
}

/** Crypto checkout (item 7): pick a network, scan or copy, pay, then give the transaction id. */
export function PortalCheckout({ orderId }: { orderId: string }) {
  const t = useTranslations('checkout');
  const ts = useTranslations('store');
  const money = useMoney();
  const router = useRouter();
  const qc = useQueryClient();
  const order = useQuery({
    queryKey: ['portal', 'order', orderId],
    queryFn: () => portalApi<OrderView>(`/portal/store/orders/${orderId}`),
    refetchInterval: (q) => (q.state.data?.payments.some((p) => p.autoChecking) ? 5000 : false),
  });
  const wallets = useQuery({
    queryKey: ['portal', 'wallets'],
    queryFn: () => portalApi<WalletView[]>('/portal/store/wallets'),
  });
  const [walletId, setWalletId] = useState<string | null>(null);
  const wallet = wallets.data?.find((w) => w.id === walletId) ?? wallets.data?.[0];
  const [txHash, setTxHash] = useState('');
  const [receipt, setReceipt] = useState<File | null>(null);
  const [progress, setProgress] = useState(0);

  const pay = useMutation({
    mutationFn: () => {
      const form = new FormData();
      form.set('walletId', wallet?.id ?? '');
      if (txHash.trim()) form.set('txHash', txHash.trim());
      if (receipt) form.set('receipt', receipt);
      return upload<OrderView>(
        `/portal/store/orders/${orderId}/payments`,
        form,
        setProgress,
        'portal',
      );
    },
    onSuccess: (o) => {
      qc.setQueryData(['portal', 'order', orderId], o);
      void qc.invalidateQueries({ queryKey: ['portal', 'licences'] });
      setTxHash('');
      setReceipt(null);
    },
  });
  const cancel = useMutation({
    mutationFn: () => portalApi(`/portal/store/orders/${orderId}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      router.push('/store');
    },
  });

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    pay.mutate();
  };
  const o = order.data;
  const open = o && (o.status === 'awaiting_payment' || o.status === 'verifying');
  const fieldErrors: Record<string, string> =
    pay.error instanceof ApiError ? pay.error.fieldErrors() : {};

  return (
    <div className="flex flex-col gap-5">
      <QueryState query={order}>
        {o ? (
          <>
            <div>
              <h1 className="flex items-center gap-3 text-2xl font-semibold">
                <Icon3D icon={Wallet} tone="emerald" size="sm" />
                <span>{t('title')}</span>
              </h1>
              <p className="text-sm text-muted">
                {o.product.name} ({o.product.model}) · {ts(`period.${o.period}`)} ·{' '}
                <strong className="text-text">{money(o.amountMinor, o.currency)}</strong>
              </p>
            </div>

            {o.status === 'paid' ? (
              <Card className="flex flex-col items-start gap-3 border-success">
                <CheckCircle2 className="size-8 text-success" aria-hidden />
                <h2 className="text-lg font-semibold">{t('paidTitle')}</h2>
                <p className="text-sm">{t('paidHelp')}</p>
                <Link href="/licences" className="text-link underline">
                  {t('toLicences')}
                </Link>
              </Card>
            ) : null}

            {open ? (
              <QueryState
                query={wallets}
                empty={
                  wallets.data?.length === 0 ? (
                    <p className="text-muted">{t('noWallets')}</p>
                  ) : undefined
                }
              >
                {wallet ? (
                  <Card className="flex flex-col gap-5">
                    <div role="tablist" aria-label={t('network')} className="flex flex-wrap gap-2">
                      {wallets.data?.map((w) => (
                        <button
                          key={w.id}
                          role="tab"
                          aria-selected={w.id === wallet.id}
                          onClick={() => {
                            setWalletId(w.id);
                          }}
                          className={cn(
                            'rounded-full border px-3 py-1.5 text-sm',
                            w.id === wallet.id
                              ? 'border-primary bg-primary text-primary-fg'
                              : 'border-line hover:bg-surface2',
                          )}
                        >
                          {w.asset} · {NETWORK_LABELS[w.network]}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-col items-center gap-5 md:flex-row md:items-start">
                      <Qr value={wallet.address} label={t('qr', { network: wallet.network })} />
                      <div className="flex w-full min-w-0 flex-col gap-3">
                        <div>
                          <p className="text-xs text-muted">{t('send')}</p>
                          <div className="flex items-center gap-2">
                            <span className="text-2xl font-semibold" dir="ltr">
                              {usdtAmount(o.amountMinor)} {wallet.asset}
                            </span>
                            <CopyButton value={usdtAmount(o.amountMinor)} label={t('copyAmount')} />
                          </div>
                        </div>
                        <div>
                          <p className="text-xs text-muted">
                            {t('to', { network: NETWORK_LABELS[wallet.network] })}
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            <code
                              className="rounded bg-surface2 px-2 py-1 text-sm break-all"
                              dir="ltr"
                            >
                              {wallet.address}
                            </code>
                            <CopyButton value={wallet.address} label={t('copyAddress')} />
                          </div>
                        </div>
                        <p className="flex items-start gap-2 rounded-lg bg-surface2 p-3 text-sm">
                          <AlertTriangle
                            className="mt-0.5 size-4 shrink-0 text-warning"
                            aria-hidden
                          />
                          {t('warning', {
                            asset: wallet.asset,
                            network: NETWORK_LABELS[wallet.network],
                          })}
                        </p>
                      </div>
                    </div>

                    <form
                      onSubmit={submit}
                      className="flex flex-col gap-4 border-t border-line pt-4"
                    >
                      <h2 className="font-semibold">{t('paidQ')}</h2>
                      <Field label={t('txHash')} hint={t('txHashHint')} error={fieldErrors.txHash}>
                        {(p) => (
                          <Input
                            {...p}
                            value={txHash}
                            onChange={(e) => {
                              setTxHash(e.target.value);
                            }}
                            dir="ltr"
                            autoComplete="off"
                            spellCheck={false}
                          />
                        )}
                      </Field>
                      <Field
                        label={t('receipt')}
                        hint={t('receiptHint')}
                        error={fieldErrors.receipt}
                      >
                        {(p) => (
                          <Input
                            {...p}
                            type="file"
                            accept="image/jpeg,image/png,image/webp,application/pdf"
                            className="pt-1.5"
                            onChange={(e) => {
                              setReceipt(e.target.files?.[0] ?? null);
                            }}
                          />
                        )}
                      </Field>
                      {Object.keys(fieldErrors).length ? null : <ProblemNote error={pay.error} />}
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="submit"
                          busy={pay.isPending}
                          disabled={!txHash.trim() && !receipt}
                        >
                          {pay.isPending && progress > 0 && progress < 1
                            ? t('uploading', { percent: Math.round(progress * 100) })
                            : t('submit')}
                        </Button>
                        {o.status === 'awaiting_payment' && !o.payments.length ? (
                          <Button
                            variant="ghost"
                            busy={cancel.isPending}
                            onClick={() => {
                              cancel.mutate();
                            }}
                          >
                            {t('cancel')}
                          </Button>
                        ) : null}
                      </div>
                      <ProblemNote error={cancel.error} />
                    </form>
                  </Card>
                ) : null}
              </QueryState>
            ) : null}

            {o.status === 'cancelled' ? <p className="text-muted">{t('cancelled')}</p> : null}

            {o.payments.length ? (
              <section className="flex flex-col gap-2">
                <h2 className="font-semibold">{t('payments')}</h2>
                {o.payments.map((p) => (
                  <PaymentStatus key={p.id} p={p} />
                ))}
              </section>
            ) : null}
          </>
        ) : null}
      </QueryState>
    </div>
  );
}
