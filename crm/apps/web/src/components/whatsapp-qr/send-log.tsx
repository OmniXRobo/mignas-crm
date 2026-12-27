'use client';

import type { QrLogPage, QrLogRow } from '@flydesk/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { MaskedPhone } from '../ui/masked-phone';
import { Button } from '../ui/button';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { QR_KEY } from './hooks';

const NAMED = ['text', 'image', 'video', 'audio', 'document', 'sticker', 'location', 'contacts'];
type Named =
  'text' | 'image' | 'video' | 'audio' | 'document' | 'sticker' | 'location' | 'contacts';

const isNamed = (k: string): k is Named => NAMED.includes(k);

/** Who sent what to whom, when, and whether it arrived. */
export function SendLog() {
  const t = useTranslations('whatsappQr');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  const q = useInfiniteQuery({
    queryKey: [...QR_KEY, 'log'],
    queryFn: ({ pageParam }) =>
      api<QrLogPage>(
        `/whatsapp/qr/log${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ''}`,
      ),
    initialPageParam: '',
    getNextPageParam: (p) => p.nextBefore ?? undefined,
    enabled: open,
  });
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  return (
    <details
      className="rounded-lg border border-line"
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
      }}
    >
      <summary className="cursor-pointer p-3 text-sm font-medium">{t('log')}</summary>
      <div className="flex flex-col gap-3 border-t border-line p-3">
        <p className="text-sm text-muted">{t('logHelp')}</p>
        {q.error ? (
          <ProblemNote error={q.error} />
        ) : q.isPending ? (
          <Spinner label={tc('loading')} />
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted">{t('logEmpty')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="text-muted">
                <tr>
                  {(
                    ['logWhen', 'logWho', 'logTo', 'logNumber', 'logWhat', 'logStatus'] as const
                  ).map((k) => (
                    <th key={k} className="p-2 text-start font-medium">
                      {t(k)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <LogLine key={r.id} row={r} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {q.hasNextPage ? (
          <Button
            className="self-start"
            variant="secondary"
            busy={q.isFetchingNextPage}
            onClick={() => void q.fetchNextPage()}
          >
            {tc('loadMore')}
          </Button>
        ) : null}
      </div>
    </details>
  );
}

function LogLine({ row: r }: { row: QrLogRow }) {
  const t = useTranslations('whatsappQr');
  const d = useDates();
  return (
    <tr className="border-t border-line align-top">
      <td className="p-2 whitespace-nowrap">{d.dateTime(r.at)}</td>
      <td className="p-2">
        {r.sentBy ?? t('logManagement')}
        {r.app ? (
          <span className="block text-xs text-muted">{t('logApp', { app: r.app })}</span>
        ) : null}
      </td>
      <td className="p-2">
        <Link href={`/inbox?c=${r.conversationId}`} className="text-link">
          {r.to.name}
        </Link>
        {r.to.phone ? (
          <span className="block text-xs text-muted">
            <MaskedPhone phone={r.to.phone} />
          </span>
        ) : null}
      </td>
      <td className="p-2">{r.number}</td>
      <td className="p-2">{t(isNamed(r.kind) ? `kind_${r.kind}` : 'kind_other')}</td>
      <td className="p-2">
        <span className={r.status === 'failed' ? 'text-danger' : undefined}>
          {t(`sent_${r.status}`)}
        </span>
        {r.error ? <span className="block text-xs text-muted">{r.error}</span> : null}
      </td>
    </tr>
  );
}
