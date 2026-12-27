'use client';

import {
  QR_LIMITED_PREFIX,
  QR_UNREACHABLE,
  type QrNumberView,
  type QrStatus,
} from '@flydesk/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { QrCode, RefreshCw, Unlink } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { ProblemNote } from '../ui/problem';
import { isLinked, QR_KEY } from './hooks';

const TONE: Record<QrStatus, 'success' | 'primary' | 'warning' | 'danger' | 'neutral'> = {
  connecting: 'primary',
  qr: 'primary',
  connected: 'success',
  reconnecting: 'warning',
  expired: 'neutral',
  logged_out: 'danger',
  restricted: 'danger',
  wrong_phone: 'danger',
  already_linked: 'danger',
  unlinked: 'neutral',
};

export function useReason(n: QrNumberView | undefined): string | null {
  const t = useTranslations('whatsappQr');
  const d = useDates();
  if (!n) return null;
  if (n.problem === QR_UNREACHABLE) return t('why_unreachable');
  if (n.problem?.startsWith(QR_LIMITED_PREFIX))
    return t('why_limited', { time: d.dateTime(n.problem.slice(QR_LIMITED_PREFIX.length)) });
  switch (n.status) {
    case 'expired':
    case 'logged_out':
    case 'restricted':
    case 'wrong_phone':
    case 'already_linked':
      return t(`why_${n.status}`);
    case 'unlinked':
      return n.problem ? t('why_remove') : null;
    default:
      return null;
  }
}

/** One linked number: its state, today's count and what can be done about it. */
export function QrNumberCard({
  number: n,
  onScan,
  scanBusy,
  children,
}: {
  number: QrNumberView;
  /** Shows a new code for this number; null while the channel is switched off. */
  onScan: (() => void) | null;
  scanBusy: boolean;
  /** Administrator controls. */
  children?: ReactNode;
}) {
  const t = useTranslations('whatsappQr');
  const tc = useTranslations('common');
  const d = useDates();
  const qc = useQueryClient();
  const reason = useReason(n);
  const [confirming, setConfirming] = useState(false);
  const act = useMutation({
    mutationFn: (what: 'reconnect' | 'unlink') =>
      api<QrNumberView>(`/whatsapp/qr/${n.id}/${what}`, { method: 'POST' }),
    onSuccess: async () => {
      setConfirming(false);
      await qc.invalidateQueries({ queryKey: QR_KEY });
    },
  });
  const linked = isLinked(n);
  const scannable = !linked && !n.unlinking;
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium">{n.name}</p>
          {n.displayPhone ? (
            <p className="text-sm text-muted">
              <bdi dir="ltr">{n.displayPhone}</bdi>
            </p>
          ) : null}
        </div>
        <Badge tone={TONE[n.status]}>{n.unlinking ? t('unlinked') : t(`status_${n.status}`)}</Badge>
      </div>
      {reason ? <p className="rounded-lg bg-surface2 p-2 text-sm">{reason}</p> : null}
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
        <span>{t('today', { sent: n.sentToday, cap: n.dailyCap })}</span>
        {n.waiting ? <span>{t('waiting', { count: n.waiting })}</span> : null}
        <span>{t('chats', { count: n.chats })}</span>
        {!linked && n.lastConnectedAt ? (
          <span>{t('lastConnected', { time: d.relative(n.lastConnectedAt) })}</span>
        ) : null}
      </p>
      <div className="flex flex-wrap gap-2">
        {scannable && onScan ? (
          <Button busy={scanBusy} onClick={onScan}>
            <QrCode className="size-4" aria-hidden />
            {t('newCode')}
          </Button>
        ) : null}
        {linked && !n.unlinking ? (
          <>
            <Button
              variant="secondary"
              busy={act.isPending && act.variables === 'reconnect'}
              onClick={() => {
                act.mutate('reconnect');
              }}
            >
              <RefreshCw className="size-4" aria-hidden />
              {t('reconnect')}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setConfirming(true);
              }}
            >
              <Unlink className="size-4" aria-hidden />
              {t('unlink')}
            </Button>
          </>
        ) : null}
      </div>
      {children}
      {confirming ? null : <ProblemNote error={act.error} />}
      {confirming ? (
        <Dialog
          open
          onOpenChange={setConfirming}
          title={t('unlinkTitle')}
          description={t('unlinkHelp')}
        >
          <ProblemNote error={act.error} />
          <div className="mt-2 flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setConfirming(false);
              }}
            >
              {tc('cancel')}
            </Button>
            <Button
              variant="danger"
              busy={act.isPending}
              onClick={() => {
                act.mutate('unlink');
              }}
            >
              {t('unlink')}
            </Button>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
