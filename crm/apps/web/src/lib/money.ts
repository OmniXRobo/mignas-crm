'use client';

import { useLocale } from 'next-intl';

/** USD cents → "$49.99" in the reader's language (USDT is shown as dollars, 1:1). */
export function useMoney() {
  const locale = useLocale();
  return (cents: number, currency = 'USD') =>
    new Intl.NumberFormat(locale === 'ar' ? 'ar-AE' : 'en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    }).format(cents / 100);
}

/** USD cents → "49.99" for amounts the client types into a wallet (always Latin digits). */
export const usdtAmount = (cents: number): string => (cents / 100).toFixed(2).replace(/\.00$/, '');
