'use client';

import {
  type AssignmentEventView,
  chatListCursor,
  type ConversationDetail,
  type ConversationSummary,
  type InboxCounts,
  type MessagePage,
  type NoteView,
  type TypingNow,
} from '@flydesk/shared';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef } from 'react';
import { api } from '@/lib/api';
import { usePoll } from '@/lib/live';

/** Without live updates (ADR 0020), the inbox checks for news every few seconds. */
export const POLL_MS = 5000;

export type InboxView = 'mine' | 'queue' | 'all';
export type InboxStatus = 'open' | 'resolved' | 'all';
export type InboxFilter = '' | 'unread' | 'waiting';

export function useConversations(
  view: InboxView,
  status: InboxStatus,
  search: string,
  labelId = '',
) {
  const poll = usePoll(POLL_MS);
  return useQuery({
    queryKey: ['inbox', 'list', { view, status, search, labelId }],
    queryFn: () =>
      api<ConversationSummary[]>(
        `/inbox/conversations?${new URLSearchParams({
          view,
          status,
          ...(search ? { search } : {}),
          ...(labelId ? { labelId } : {}),
        }).toString()}`,
      ),
    refetchInterval: poll,
  });
}

/** Same size as the API's page: a shorter page means the list has ended. */
const LIST_PAGE = 50;

/** The chat list, a page at a time as the person scrolls. */
export function useChatPages(
  view: InboxView,
  status: InboxStatus,
  search: string,
  labelId: string,
  filter: InboxFilter,
  statusId = '',
) {
  const poll = usePoll(POLL_MS);
  return useInfiniteQuery({
    queryKey: ['inbox', 'list', { view, status, search, labelId, statusId, filter, paged: true }],
    queryFn: ({ pageParam }) =>
      api<ConversationSummary[]>(
        `/inbox/conversations?${new URLSearchParams({
          view,
          status,
          ...(search ? { search } : {}),
          ...(labelId ? { labelId } : {}),
          ...(statusId ? { statusId } : {}),
          ...(filter ? { filter } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        }).toString()}`,
      ),
    initialPageParam: '',
    getNextPageParam: (last) => {
      const row = last.at(-1);
      return last.length >= LIST_PAGE && row ? chatListCursor(row) : undefined;
    },
    refetchInterval: poll,
  });
}

export function useCounts(enabled = true) {
  const poll = usePoll(POLL_MS);
  return useQuery({
    queryKey: ['inbox', 'counts'],
    queryFn: () => api<InboxCounts>('/inbox/counts'),
    refetchInterval: poll,
    enabled,
  });
}

export function useConversation(id: string) {
  const poll = usePoll(POLL_MS * 2, 60_000);
  return useQuery({
    queryKey: ['inbox', 'c', id],
    queryFn: () => api<ConversationDetail>(`/inbox/conversations/${id}`),
    refetchInterval: poll,
  });
}

export function useLatestMessages(id: string) {
  const poll = usePoll(POLL_MS);
  return useQuery({
    queryKey: ['inbox', 'm', id],
    queryFn: () => api<MessagePage>(`/inbox/conversations/${id}/messages`),
    refetchInterval: poll,
  });
}

/** Who assigned the chat to whom, and when (ADR 0032); refreshed whenever the holder changes. */
export function useAssignmentLog(id: string, holder: string | null) {
  return useQuery({
    queryKey: ['inbox', 'assignments', id, holder],
    queryFn: () => api<AssignmentEventView[]>(`/inbox/conversations/${id}/assignments`),
  });
}

export function useNotes(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ['inbox', 'notes', id],
    queryFn: () => api<NoteView[]>(`/inbox/conversations/${id}/notes`),
    enabled,
  });
}

/** Colleagues replying in this chat; checked often only while someone is. */
export function useTyping(id: string) {
  const poll = usePoll(POLL_MS);
  return useQuery({
    queryKey: ['inbox', 'typing', id],
    queryFn: () => api<TypingNow>(`/inbox/conversations/${id}/typing`),
    refetchInterval: (q) => (q.state.data?.people.length ? 2000 : poll),
  });
}

/** Tells colleagues this person is writing, at most every few seconds. */
export function useTypingPing(id: string) {
  const last = useRef(0);
  return useCallback(() => {
    const now = Date.now();
    if (now - last.current < 4000) return;
    last.current = now;
    void api(`/inbox/conversations/${id}/typing`, { method: 'POST' }).catch(() => undefined);
  }, [id]);
}

/** Refreshes everything the inbox shows after an action. */
export function useRefreshInbox() {
  const qc = useQueryClient();
  return useCallback(() => qc.invalidateQueries({ queryKey: ['inbox'] }), [qc]);
}

const graphemes = (s: string): string[] =>
  [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].map((g) => g.segment);

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length > 1)
    return (
      (graphemes(parts[0] ?? '')[0] ?? '') + (graphemes(parts.at(-1) ?? '')[0] ?? '')
    ).toUpperCase();
  return graphemes(parts[0] ?? '?')
    .slice(0, 2)
    .join('')
    .toUpperCase();
}
