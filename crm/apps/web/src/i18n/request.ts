import { cookies } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { PREF_COOKIES, readLocale } from '@/lib/prefs';

/** No locale in the URL: the language comes from the preferences cookie (synced from the profile). */
export default getRequestConfig(async () => {
  const store = await cookies();
  const locale = readLocale(store.get(PREF_COOKIES.locale)?.value);
  const messages = (await import(`../messages/${locale}.json`)) as {
    default: Record<string, unknown>;
  };
  return { locale, messages: messages.default, timeZone: 'Asia/Dubai' };
});
