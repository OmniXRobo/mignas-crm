'use client';

import type { SocialAccountView } from '@flydesk/shared';
import { useTranslations } from 'next-intl';
import { useDates } from '@/lib/format';

/**
 * Until when an account stays signed in (ADR 0074), with what to do before that. Platforms that
 * renew access by themselves without saying when the sign-in ends say so, instead of a guess.
 */
export function SignInNote({ account }: { account: SocialAccountView }) {
  const t = useTranslations('socialSettings.signInState');
  const d = useDates();
  const { state, expiresAt } = account.signIn;
  if (!account.enabled || account.publishVia === 'buffer') return null;
  const how = account.platform === 'youtube' ? 'youtube' : 'other';
  if (state === 'expired')
    return (
      <p role="alert" className="text-xs text-danger">
        {t('expired')} {t(`reconnect.${how}`)}
      </p>
    );
  if (state === 'expiring' && expiresAt)
    return (
      <p role="alert" className="text-xs text-warning">
        {t('expiring', { at: d.dateTime(expiresAt) })} {t(`reconnect.${how}`)}
      </p>
    );
  if (state === 'unknown') return <p className="text-xs text-muted">{t(`unknown.${how}`)}</p>;
  return expiresAt ? (
    <p className="text-xs text-muted">{t('until', { at: d.dateTime(expiresAt) })}</p>
  ) : null;
}
