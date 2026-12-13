'use client';

import type { LeadAutomationOptions } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ApiError, api } from '@/lib/api';

export const LEAD_OPTIONS_KEY = ['lead-automation', 'options'] as const;

export function useLeadOptions() {
  return useQuery({
    queryKey: LEAD_OPTIONS_KEY,
    queryFn: () => api<LeadAutomationOptions>('/lead-automation/options'),
  });
}

/** Labels for assignment methods, with the raw value for anything new. */
export function useMethodLabel(): (method: string | null) => string {
  const t = useTranslations('leadAuto');
  return (m) => {
    if (!m) return '';
    const key = `method.${m}`;
    return t.has(key) ? t(key) : m;
  };
}

export function fieldError(error: unknown, path: string): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  return error.problem.errors?.find((e) => e.path === path || e.path.startsWith(`${path}.`))
    ?.message;
}

export const csv = (s: string): string[] =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
