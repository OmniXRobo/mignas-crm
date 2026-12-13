'use client';

import type { SocialContentStatus, SocialLibraryOptions, ScheduleStatus } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { ApiError, api } from '@/lib/api';

export const OPTIONS_KEY = ['social', 'library', 'options'] as const;

/** Accounts, destinations, groups, departments and settings for every social screen. */
export function useLibraryOptions() {
  return useQuery({
    queryKey: OPTIONS_KEY,
    queryFn: () => api<SocialLibraryOptions>('/social/library/options'),
  });
}

export function fieldError(error: unknown, path: string): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  return error.problem.errors?.find((e) => e.path === path || e.path.startsWith(`${path}.`))
    ?.message;
}

export const CONTENT_TONE: Record<
  SocialContentStatus,
  'neutral' | 'success' | 'warning' | 'danger' | 'primary'
> = {
  draft: 'neutral',
  ready: 'primary',
  archived: 'neutral',
};

export const SCHEDULE_TONE: Record<
  ScheduleStatus,
  'neutral' | 'success' | 'warning' | 'danger' | 'primary'
> = {
  draft: 'neutral',
  awaiting_approval: 'warning',
  active: 'success',
  paused: 'warning',
  completed: 'neutral',
  cancelled: 'neutral',
};

/** Media files are served by the API to signed-in staff. */
export const mediaUrl = (fileId: string, download = false): string =>
  `/api/v1/social/library/media/${fileId}${download ? '?download=1' : ''}`;

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
