'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { cn } from './cn';

/** "+971503588229" → "+971 xxxxxx 229": the country code and last three digits stay visible. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return phone.replace(/\d/g, 'x');
  const head = digits.slice(0, 3);
  const tail = digits.slice(-3);
  return `${phone.trim().startsWith('+') ? '+' : ''}${head} ${'x'.repeat(digits.length - 6)} ${tail}`;
}

/** True when a name is only a phone number (customers who never gave a name). */
export function looksLikePhone(text: string): boolean {
  return /^\+?[\d\s()-]{7,}$/.test(text.trim());
}

/**
 * A customer's number, hidden by default (shoulder-surfing on shared screens); the eye button
 * shows it. Calls and WhatsApp links still use the full number.
 */
export function MaskedPhone({ phone, className }: { phone: string; className?: string }) {
  const t = useTranslations('common');
  const [shown, setShown] = useState(false);
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1', className)}>
      <span className="truncate" dir="ltr">
        {shown ? phone : maskPhone(phone)}
      </span>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setShown((s) => !s);
        }}
        aria-label={shown ? t('hideNumber') : t('showNumber')}
        aria-pressed={shown}
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface2 hover:text-text focus-visible:outline-2 focus-visible:outline-primary"
      >
        {shown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
      </button>
    </span>
  );
}

/** wa.me link: opens the WhatsApp or WhatsApp Business app on the phone or computer. */
export function waMeLink(phone: string): string {
  return `https://wa.me/${phone.replace(/\D/g, '')}`;
}

/** tel: link: opens the phone's dialler. */
export function telLink(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, '')}`;
}
