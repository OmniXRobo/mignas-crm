'use client';

import type { QrChannelView, QrNumberView } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { QrCode } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { ProblemNote } from '../ui/problem';
import { pollEvery, QR_KEY, useQrLink } from './hooks';
import { QrNumberCard } from './number-card';
import { ScanDialog } from './scan-dialog';
import { SendLog } from './send-log';
import { QrWarning } from './warning';

/**
 * My WhatsApp: a consultant links their own number by QR code (ADR 0073). Hidden while the
 * business has the channel off and the person never linked anything.
 */
export function MyQrSection() {
  const t = useTranslations('whatsappQr');
  const [scanning, setScanning] = useState<QrNumberView | null>(null);
  const q = useQuery({
    queryKey: [...QR_KEY, 'mine'],
    queryFn: () => api<QrChannelView>('/whatsapp/qr/mine'),
    refetchInterval: (query) => pollEvery(query.state.data?.numbers),
  });
  const link = useQrLink(setScanning);
  const v = q.data;
  if (q.error) return <ProblemNote error={q.error} />;
  if (!v || (!v.enabled && !v.numbers.length)) return null;
  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <QrCode className="size-5" aria-hidden />
          {t('myTitle')}
        </h2>
        <p className="mt-1 text-sm text-muted">{t('help')}</p>
      </div>
      <QrWarning copyHistory={v.copyHistory} />
      {!v.enabled ? (
        <p className="rounded-lg bg-surface2 p-3 text-sm">{t('off')}</p>
      ) : !v.running ? (
        <p role="status" className="rounded-lg bg-surface2 p-3 text-sm text-danger">
          {t('notRunning')}
        </p>
      ) : null}
      {v.numbers.map((n) => (
        <QrNumberCard
          key={n.id}
          number={n}
          scanBusy={link.isPending && link.variables.accountId === n.id}
          onScan={
            v.enabled
              ? () => {
                  link.mutate({ accountId: n.id });
                }
              : null
          }
        />
      ))}
      {v.enabled ? (
        <Button
          className="self-start"
          variant={v.numbers.length ? 'secondary' : 'primary'}
          busy={link.isPending && !link.variables.accountId}
          onClick={() => {
            link.mutate({});
          }}
        >
          <QrCode className="size-4" aria-hidden />
          {t(v.numbers.length ? 'linkAnother' : 'linkMine')}
        </Button>
      ) : null}
      <ProblemNote error={link.error} />
      {v.numbers.length ? <SendLog /> : null}
      {scanning ? (
        <ScanDialog
          number={scanning}
          copyHistory={v.copyHistory}
          onClose={() => {
            setScanning(null);
          }}
        />
      ) : null}
    </Card>
  );
}
