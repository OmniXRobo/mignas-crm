'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { PREF_COOKIES, writePrefCookie } from '@/lib/prefs';

/** Switches EN ⇄ AR before sign-in (after sign-in the profile setting takes over). */
export function LanguageToggle() {
  const t = useTranslations('auth');
  const locale = useLocale();
  const router = useRouter();
  return (
    <button
      type="button"
      className="rounded-md px-2 py-1 text-sm text-link hover:underline"
      lang={locale === 'ar' ? 'en' : 'ar'}
      onClick={() => {
        writePrefCookie(PREF_COOKIES.locale, locale === 'ar' ? 'en' : 'ar');
        router.refresh();
      }}
    >
      {t('language')}
    </button>
  );
}
