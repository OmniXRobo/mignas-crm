'use client';

import { TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';

/** Shown wherever a number can be linked: what this channel is and what it can cost. */
export function QrWarning({ copyHistory }: { copyHistory: boolean }) {
  const t = useTranslations('whatsappQr');
  return (
    <div
      role="note"
      className="flex gap-3 rounded-lg border border-warning bg-surface2 p-3 text-sm"
    >
      <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />
      <div className="flex flex-col gap-1">
        <p className="font-semibold">{t('warningTitle')}</p>
        <ul className="list-disc space-y-1 ps-4">
          <li>{t('warning1')}</li>
          <li>{t('warning2')}</li>
          <li>{t(copyHistory ? 'warning3History' : 'warning3')}</li>
        </ul>
      </div>
    </div>
  );
}
