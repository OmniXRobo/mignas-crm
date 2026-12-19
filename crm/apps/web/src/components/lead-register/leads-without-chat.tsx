'use client';

import type { RegisterLeadView } from '@flydesk/shared';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Avatar } from '../inbox/chat-list';
import { StatusChip } from '../inbox/client-status';
import { Button } from '../ui/button';
import { looksLikePhone, MaskedPhone, maskPhone } from '../ui/masked-phone';
import { Card } from '../ui/card';
import { ProblemNote } from '../ui/problem';
import { LeadDetailsDialog } from './lead-details';

/**
 * Leads with no WhatsApp chat yet (imported or typed in before a number was connected, or with
 * an email only), listed under the Clients page's chats so every client is in one place
 * (ADR 0067). Opening one opens the lead.
 */
export function LeadsWithoutChat({ search, statusId }: { search: string; statusId: string }) {
  const t = useTranslations('clients');
  const tl = useTranslations('leadRegister');
  const dates = useDates();
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const digits = search.replace(/\D/g, '');
  const params = new URLSearchParams({
    chat: 'none',
    ...(search ? (digits.length >= 4 ? { mobile: search } : { name: search }) : {}),
    ...(statusId ? { statusId } : {}),
  });
  const list = useInfiniteQuery({
    queryKey: ['lead-register', 'leads', 'no-chat', params.toString()],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api<{ rows: RegisterLeadView[]; more: boolean }>(
        `/lead-register/leads?${params.toString()}&page=${String(pageParam)}`,
      ),
    getNextPageParam: (last, all) => (last.more ? all.length + 1 : undefined),
  });
  const rows = (list.data?.pages ?? []).flatMap((p) => p.rows);
  if (list.isPending || (!rows.length && !list.error)) return null;
  return (
    <section aria-labelledby="no-chat-h" className="flex flex-col gap-3">
      <div>
        <h2 id="no-chat-h" className="text-base font-semibold">
          {t('noChatTitle', { count: rows.length })}
        </h2>
        <p className="text-sm text-muted">{t('noChatHelp')}</p>
      </div>
      {list.error ? (
        <ProblemNote error={list.error} />
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[640px] text-start text-sm">
            <thead className="bg-surface2 text-xs text-muted">
              <tr>
                <th className="px-4 py-2 text-start font-medium">{t('name')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('phone')}</th>
                <th className="px-4 py-2 text-start font-medium">{tl('col.status')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('with')}</th>
                <th className="px-4 py-2 text-start font-medium">{tl('col.date')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((l) => {
                const raw = l.name ?? l.mobile ?? l.email ?? '—';
                const name = looksLikePhone(raw) ? maskPhone(raw) : raw;
                return (
                  <tr key={l.id} className="border-t border-line hover:bg-surface2/60">
                    <td className="px-4 py-2">
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(l.id);
                        }}
                        className="flex items-center gap-3 text-start font-medium text-link hover:underline"
                      >
                        <Avatar name={name} />
                        <span dir="auto">{name}</span>
                      </button>
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      {l.mobile ? <MaskedPhone phone={l.mobile} /> : (l.email ?? '—')}
                    </td>
                    <td className="px-4 py-2">
                      {l.status ? <StatusChip status={l.status} /> : '—'}
                    </td>
                    <td className="px-4 py-2">{l.consultant?.name ?? '—'}</td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      {l.leadDate ?? dates.day(l.receivedAt)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      {list.hasNextPage ? (
        <div className="flex justify-center">
          <Button
            variant="secondary"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage ? t('loading') : t('more')}
          </Button>
        </div>
      ) : null}
      {open ? (
        <LeadDetailsDialog
          id={open}
          onClose={() => {
            setOpen(null);
            void qc.invalidateQueries({ queryKey: ['lead-register'] });
          }}
        />
      ) : null}
    </section>
  );
}
