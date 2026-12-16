'use client';

import type { NoticeList, NoticeView } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { cn } from '../ui/cn';

const KEY = ['workspace', 'notices'];

/** The bell: chats and leads handed over, follow-ups coming due (ADR 0062). */
export function NoticeBell() {
  const t = useTranslations('workspace');
  const router = useRouter();
  const qc = useQueryClient();
  const d = useDates();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => api<NoticeList>('/workspace/notices'),
    refetchInterval: 60_000,
  });
  const read = useMutation({
    mutationFn: (id: string | null) =>
      api<undefined>('/workspace/notices/read', { method: 'POST', body: { id } }),
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (
        e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)
      )
        setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  const unread = q.data?.unread ?? 0;
  const go = (n: NoticeView) => {
    if (!n.read) read.mutate(n.id);
    setOpen(false);
    router.push(n.url);
  };
  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        className="relative rounded-md p-2 text-muted hover:bg-surface2"
        aria-label={unread ? t('bellUnread', { count: unread }) : t('bell')}
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
        }}
      >
        <Bell className="size-5" aria-hidden />
        {unread ? (
          <span
            aria-hidden
            className="absolute end-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-fg"
          >
            {unread > 99 ? '99+' : unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="absolute end-0 top-11 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-surface shadow-xl">
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <p className="text-sm font-semibold">{t('notices')}</p>
            {unread ? (
              <button
                type="button"
                className="text-xs text-link"
                onClick={() => {
                  read.mutate(null);
                }}
              >
                {t('markAllRead')}
              </button>
            ) : null}
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {q.data?.notices.length ? (
              q.data.notices.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => {
                      go(n);
                    }}
                    className={cn(
                      'flex w-full flex-col gap-0.5 border-b border-line px-3 py-2 text-start text-sm hover:bg-surface2',
                      n.read ? 'text-muted' : 'text-text',
                    )}
                  >
                    <span className={cn(!n.read && 'font-semibold')}>{n.title}</span>
                    {n.body ? <span className="line-clamp-2 text-xs">{n.body}</span> : null}
                    <span className="text-[11px] text-muted">{d.relative(n.createdAt)}</span>
                  </button>
                </li>
              ))
            ) : (
              <li className="px-3 py-6 text-center text-sm text-muted">{t('noNotices')}</li>
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
