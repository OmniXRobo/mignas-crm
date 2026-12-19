'use client';

import type { ClientBoard, ClientCard, RegisterOptions } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { useLocale } from 'next-intl';
import { api } from '@/lib/api';

export const OPTIONS_KEY = ['lead-register', 'options'] as const;

/** Consultants, statuses and what the signed-in person may do with the lead register. */
export function useRegisterOptions() {
  return useQuery({
    queryKey: OPTIONS_KEY,
    queryFn: () => api<RegisterOptions>('/lead-register/options'),
    staleTime: 60_000,
  });
}

/** AED amounts ("AED 500,000") in the reader's language. */
export function useAed() {
  const locale = useLocale();
  return (aed: number) =>
    new Intl.NumberFormat(locale === 'ar' ? 'ar-AE' : 'en-US', {
      style: 'currency',
      currency: 'AED',
      maximumFractionDigits: aed % 1 === 0 ? 0 : 2,
    }).format(aed);
}

/** The text typed for an amount: "500,000" or "500000" → 500000; blank → null. */
export function amount(v: string): number | null | undefined {
  const t = v.replace(/[,\s]/g, '');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export const TEMPLATE_URL = '/api/v1/lead-register/template';

/**
 * The client board with the leads that have no WhatsApp chat yet (ADR 0067), so imported and
 * hand-typed leads show on the board and the wall screen like every other client.
 */
export async function clientBoardWithLeads(query: URLSearchParams): Promise<ClientBoard> {
  const qs = query.toString();
  const [board, leads] = await Promise.all([
    api<ClientBoard>(`/inbox/client-board?${qs}`),
    api<ClientCard[]>(`/lead-register/board-cards?${qs}`),
  ]);
  return { ...board, cards: [...board.cards, ...leads] };
}
