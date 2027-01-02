'use client';

import type { QrCodeView, QrNumberView } from '@flydesk/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { isLinked, QR_KEY, useQrLink } from './hooks';
import { useReason } from './number-card';

/** The code to scan. WhatsApp changes it every 20 seconds or so; the dialog follows. */
export function ScanDialog({
  number,
  copyHistory,
  onClose,
}: {
  number: QrNumberView;
  copyHistory: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('whatsappQr');
  const notify = useToast();
  const qc = useQueryClient();
  const again = useQrLink(() => undefined);
  const [image, setImage] = useState<string | null>(null);
  const q = useQuery({
    queryKey: [...QR_KEY, 'code', number.id],
    queryFn: () => api<QrCodeView>(`/whatsapp/qr/${number.id}/code`),
    refetchInterval: 2_000,
    // A code is a key to the chats: it is not kept once the dialog is closed.
    gcTime: 0,
  });
  const code = q.data?.code ?? null;
  const n = q.data?.number;
  const connected = n?.status === 'connected';
  const reason = useReason(n);

  useEffect(() => {
    let current = true;
    if (!code) {
      setImage(null);
      return;
    }
    void QRCode.toDataURL(code, { margin: 2, width: 264, errorCorrectionLevel: 'L' }).then(
      (url) => {
        if (current) setImage(url);
      },
    );
    return () => {
      current = false;
    };
  }, [code]);

  useEffect(() => {
    if (!connected) return;
    notify(t(copyHistory ? 'scanDoneHistory' : 'scanDone'));
    void qc.invalidateQueries({ queryKey: QR_KEY });
    onClose();
  }, [connected, copyHistory, notify, onClose, qc, t]);

  const over = n && !isLinked(n) && !['connecting', 'qr'].includes(n.status) ? n.status : null;
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (o) return;
        void qc.invalidateQueries({ queryKey: QR_KEY });
        onClose();
      }}
      title={t('scanTitle')}
    >
      <div className="flex flex-col gap-4">
        <ol className="ms-5 list-decimal space-y-1 text-sm">
          <li>{t('scan1')}</li>
          <li>{t('scan2')}</li>
          <li>{t('scan3')}</li>
        </ol>
        <div
          aria-live="polite"
          className="flex min-h-[280px] flex-col items-center justify-center gap-3 rounded-lg bg-surface2 p-2 text-center text-sm"
        >
          {over && over !== 'connected' && over !== 'reconnecting' ? (
            <>
              <p className="max-w-sm">{reason ?? t('why_logged_out')}</p>
              <Button
                busy={again.isPending}
                onClick={() => {
                  again.mutate({ accountId: number.id }, { onSuccess: () => void q.refetch() });
                }}
              >
                {t('newCode')}
              </Button>
            </>
          ) : image && code ? (
            <img src={image} width={264} height={264} alt={t('codeAlt')} className="rounded" />
          ) : (
            <>
              <Spinner label={t('codeSoon')} />
              <p className="text-muted">{t('codeSoon')}</p>
            </>
          )}
        </div>
        <p className="text-xs text-muted">{t('codeRefresh')}</p>
        <ProblemNote error={q.error ?? again.error} />
      </div>
    </Dialog>
  );
}
