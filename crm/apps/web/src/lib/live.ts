'use client';

import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import { refresh } from './api';

/**
 * Live updates (ADR 0020): one Server-Sent Events stream per tab. An event only says what
 * changed; the queries refetch through the usual API, so permissions apply as always. While the
 * stream is down the screens fall back to checking every few seconds.
 */
let connected = false;
const subscribers = new Set<() => void>();

function setConnected(v: boolean): void {
  if (connected === v) return;
  connected = v;
  for (const s of subscribers) s();
}

/** True while live updates are arriving, so screens can check for news less often. */
export function useLiveConnected(): boolean {
  return useSyncExternalStore(
    (fn) => {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },
    () => connected,
    () => false,
  );
}

/** Polling interval: quick without live updates, a slow safety net with them. */
export function usePoll(fallbackMs: number, liveMs = 30_000): number {
  return useLiveConnected() ? liveMs : fallbackMs;
}

/** What the inbox shows; templates and quick replies change rarely and are left alone. */
const INBOX_PARTS = new Set(['list', 'counts', 'c', 'm', 'notes', 'files', 'assign-list']);

function onInbox(qc: QueryClient): void {
  void qc.invalidateQueries({
    predicate: (q) => q.queryKey[0] === 'inbox' && INBOX_PARTS.has(String(q.queryKey[1])),
  });
}

/** Opens the stream for the signed-in staff app; reconnects, refreshing the session if needed. */
export function useLiveUpdates(enabled: boolean): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let stopped = false;

    const open = () => {
      es = new EventSource('/api/v1/live', { withCredentials: true });
      es.addEventListener('ready', () => {
        failures = 0;
        setConnected(true);
        // Anything missed while disconnected.
        onInbox(qc);
      });
      es.addEventListener('inbox', () => {
        onInbox(qc);
      });
      es.addEventListener('typing', () => {
        void qc.invalidateQueries({ queryKey: ['inbox', 'typing'] });
      });
      es.addEventListener('social', () => {
        void qc.invalidateQueries({ queryKey: ['social'] });
      });
      es.addEventListener('calls', () => {
        void qc.invalidateQueries({ queryKey: ['calls', 'active'] });
      });
      es.onerror = () => {
        setConnected(false);
        // The browser retries by itself unless the server refused (signed out, expired session).
        if (es?.readyState !== EventSource.CLOSED) return;
        es.close();
        failures += 1;
        const wait = Math.min(60_000, 2_000 * 2 ** Math.min(failures, 5));
        retry = setTimeout(() => {
          if (stopped) return;
          void refresh('staff').finally(() => {
            if (!stopped) open();
          });
        }, wait);
      };
    };
    open();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      es?.close();
      setConnected(false);
    };
  }, [enabled, qc]);
}
