'use client';

import type { AutoAssignView, StaffOption } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Shuffle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { ProblemNote } from '../ui/problem';

/**
 * Share new chats automatically (ADR 0027): per WhatsApp number, the people new customers are
 * handed to, each time to whoever has the fewest open chats. Returning customers stay with the
 * person who helped them before.
 */
export function AutoAssignCard({ staff }: { staff: StaffOption[] }) {
  const t = useTranslations('autoAssign');
  const numbers = useQuery({
    queryKey: ['inbox', 'auto-assign'],
    queryFn: () => api<AutoAssignView[]>('/inbox/auto-assign'),
  });
  if (numbers.error) return <ProblemNote error={numbers.error} />;
  if (!numbers.data?.length) return null;
  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Shuffle className="size-5" aria-hidden />
          {t('title')}
        </h2>
        <p className="mt-1 text-sm text-muted">{t('help')}</p>
      </div>
      {numbers.data.map((n) => (
        <NumberSharing key={n.channelAccountId} n={n} staff={staff} />
      ))}
    </Card>
  );
}

function NumberSharing({ n, staff }: { n: AutoAssignView; staff: StaffOption[] }) {
  const t = useTranslations('autoAssign');
  return (
    <SharingEditor
      legend={n.phone ? `${n.name} (${n.phone})` : n.name}
      path={`/inbox/auto-assign/${n.channelAccountId}`}
      queryKey={['inbox', 'auto-assign']}
      userIds={n.userIds}
      canEdit={n.canEdit}
      staff={staff}
      offText={t('nowOff')}
      savedOffText={t('savedOff')}
    />
  );
}

/**
 * The people a number's or an ad's new chats are shared among: who it is now, and, for those who
 * may change it, a tick list of colleagues with their open chats.
 */
export function SharingEditor({
  legend,
  path,
  queryKey,
  userIds,
  canEdit,
  staff,
  offText,
  savedOffText,
  children,
}: {
  legend: ReactNode;
  path: string;
  queryKey: readonly unknown[];
  userIds: string[];
  canEdit: boolean;
  staff: StaffOption[];
  offText: string;
  savedOffText: string;
  children?: ReactNode;
}) {
  const t = useTranslations('autoAssign');
  const toast = useToast();
  const qc = useQueryClient();
  const [picked, setPicked] = useState<string[]>(userIds);
  useEffect(() => {
    setPicked(userIds);
  }, [userIds]);
  const changed = picked.join() !== userIds.join();
  const name = (id: string) => staff.find((s) => s.id === id)?.name ?? '';

  const save = useMutation({
    mutationFn: () =>
      api<{ userIds: string[] }>(path, {
        method: 'PUT',
        body: { userIds: picked },
      }),
    onSuccess: (v) => {
      toast(v.userIds.length ? t('saved', { count: v.userIds.length }) : savedOffText, 'success');
      void qc.invalidateQueries({ queryKey });
    },
  });

  return (
    <fieldset className="flex flex-col gap-2 rounded-xl border border-line p-3">
      <legend className="px-1 text-sm font-medium">{legend}</legend>
      {children}
      <p className="text-sm text-muted">
        {userIds.length
          ? t('nowOn', { names: userIds.map(name).filter(Boolean).join(', ') })
          : offText}
      </p>
      {canEdit ? (
        <>
          <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {staff.map((s) => (
              <label
                key={s.id}
                className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-surface2"
              >
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--color-primary)]"
                  checked={picked.includes(s.id)}
                  onChange={(e) => {
                    setPicked((p) =>
                      e.target.checked ? [...p, s.id] : p.filter((id) => id !== s.id),
                    );
                  }}
                />
                <span className="min-w-0 flex-1 truncate" dir="auto">
                  {s.name}
                </span>
                <span className="shrink-0 text-xs text-muted">
                  {t('openChats', { count: s.openChats })}
                </span>
              </label>
            ))}
          </div>
          {save.error ? <ProblemNote error={save.error} /> : null}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!changed || save.isPending}
              onClick={() => {
                save.mutate();
              }}
            >
              {t('save')}
            </Button>
            {picked.length ? (
              <Button
                variant="ghost"
                onClick={() => {
                  setPicked([]);
                }}
              >
                {t('clear')}
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
    </fieldset>
  );
}
