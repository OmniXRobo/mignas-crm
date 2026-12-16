'use client';

import type { MyWhatsAppView } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { Smartphone } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';
import { MY_WA_KEY, StatusBadge } from '../pages/my-whatsapp';

/**
 * A thin line above the chat list: the consultant's own WhatsApp number and its state, or a
 * "Connect WhatsApp" link when they have none yet and the business set the Meta app up.
 */
export function MyWhatsAppBar() {
  const t = useTranslations('myWhatsapp');
  const me = useMe();
  const q = useQuery({
    queryKey: MY_WA_KEY,
    queryFn: () => api<MyWhatsAppView>('/whatsapp/mine'),
    enabled: me.can('conversation.reply'),
    staleTime: 60_000,
  });
  const v = q.data;
  if (!v) return null;
  const n = v.numbers[0];
  if (!n && !v.signup) return null;
  return (
    <Link
      href="/my-whatsapp"
      className="flex items-center gap-2 border-b border-line bg-surface2/60 px-3 py-1.5 text-xs hover:bg-surface2"
    >
      <Smartphone className="size-4 shrink-0 text-link" aria-hidden />
      {n ? (
        <>
          <span className="truncate" dir="ltr">
            {n.displayPhone ?? n.name}
          </span>
          <StatusBadge status={n.status} />
          {v.numbers.length > 1 ? (
            <span className="text-muted">+{v.numbers.length - 1}</span>
          ) : null}
        </>
      ) : (
        <span className="font-medium text-link">{t('connect')}</span>
      )}
    </Link>
  );
}
