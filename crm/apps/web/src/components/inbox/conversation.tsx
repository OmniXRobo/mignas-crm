'use client';

import type {
  AssignmentEventView,
  ConversationDetail,
  MessagePage,
  MessageView,
} from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  CalendarPlus,
  CheckCircle2,
  Info,
  Phone,
  RotateCcw,
  UserCheck,
  UserPlus,
  UserRoundPlus,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { TaskDialog } from '../workspace/task-dialog';
import { TransferDialog } from '../workspace/transfer';
import { Bubble } from './bubble';
import { Avatar } from './chat-list';
import { useCalls } from './calls';
import { Composer, PhoneAppNote } from './composer';
import { ContactPanel } from './contact-panel';
import { ForwardDialog } from './forward-dialog';
import { ChatIdContext } from './products';
import {
  useAssignmentLog,
  useConversation,
  useLatestMessages,
  useRefreshInbox,
  useTyping,
} from './hooks';
import type { Pending, PendingSink } from './sender';

export function ConversationPane({ id, onBack }: { id: string; onBack: () => void }) {
  const t = useTranslations('inbox');
  const detail = useConversation(id);
  const [info, setInfo] = useState(false);
  const refresh = useRefreshInbox();
  const unread = detail.data?.unreadCount ?? 0;

  // Opening a chat marks it read.
  useEffect(() => {
    if (unread > 0)
      void api(`/inbox/conversations/${id}/read`, { method: 'POST' })
        .then(refresh)
        .catch(() => undefined);
  }, [id, unread, refresh]);

  if (detail.isPending)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Spinner label={t('loading')} />
      </div>
    );
  if (detail.error)
    return (
      <div className="flex h-full flex-col gap-3 p-4">
        <BackButton onBack={onBack} />
        {detail.error instanceof ApiError && detail.error.status === 404 ? (
          <p className="text-muted">{t('gone')}</p>
        ) : (
          <ProblemNote error={detail.error} />
        )}
      </div>
    );

  const c = detail.data;
  return (
    <div className="flex h-full min-h-0">
      <section aria-label={c.contact.displayName} className="flex min-w-0 flex-1 flex-col">
        <Header
          c={c}
          onBack={onBack}
          onInfo={() => {
            setInfo((v) => !v);
          }}
          infoOpen={info}
        />
        <ChatIdContext.Provider value={c.id}>
          <Messages c={c} />
        </ChatIdContext.Provider>
      </section>
      {info ? (
        <ContactPanel
          c={c}
          onClose={() => {
            setInfo(false);
          }}
        />
      ) : null}
    </div>
  );
}

function BackButton({ onBack }: { onBack: () => void }) {
  const t = useTranslations('inbox');
  return (
    <button
      type="button"
      onClick={onBack}
      className="rounded-full p-2 text-muted hover:bg-surface2 md:hidden"
      aria-label={t('backToChats')}
    >
      <ArrowLeft className="size-5 rtl:-scale-x-100" aria-hidden />
    </button>
  );
}

function Header({
  c,
  onBack,
  onInfo,
  infoOpen,
}: {
  c: ConversationDetail;
  onBack: () => void;
  onInfo: () => void;
  infoOpen: boolean;
}) {
  const t = useTranslations('inbox');
  const toast = useToast();
  const refresh = useRefreshInbox();
  const tw = useTranslations('workspace');
  const [assigning, setAssigning] = useState(false);
  const [handing, setHanding] = useState(false);
  const [following, setFollowing] = useState(false);
  const status = useMutation({
    mutationFn: (next: 'open' | 'resolved') =>
      api(`/inbox/conversations/${c.id}/status`, { method: 'PATCH', body: { status: next } }),
    onSuccess: (_d, next) => {
      toast(t(next === 'resolved' ? 'resolvedToast' : 'reopenedToast'));
      void refresh();
    },
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  const claim = useMutation({
    mutationFn: (userId: string) =>
      api(`/inbox/conversations/${c.id}/assign`, { body: { assigneeId: userId } }),
    onSuccess: () => {
      toast(t('claimedToast'));
      void refresh();
    },
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  const who = useMe();
  const me = who.id;
  // A consultant hands their own chat to a colleague; managers use Assign instead.
  const canHand = !c.can.assign && who.can('conversation.transfer') && c.assignee?.id === me;
  const calls = useCalls();
  const typing = useTyping(c.id);
  const people = typing.data?.people ?? [];
  const replying = people.length
    ? people.length === 1
      ? t('isReplying', { name: people[0]?.name ?? t('management') })
      : t('severalReplying', { count: people.length })
    : null;
  return (
    <header className="flex h-16 shrink-0 items-center gap-2 border-b border-line bg-surface2 px-2 sm:px-3">
      <BackButton onBack={onBack} />
      <button
        type="button"
        onClick={onInfo}
        aria-expanded={infoOpen}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 text-start"
      >
        <Avatar name={c.contact.displayName} />
        <span className="min-w-0">
          <span className="block truncate font-semibold" dir="auto">
            {c.contact.displayName}
          </span>
          {replying ? (
            <span className="block truncate text-xs font-medium text-success" aria-live="polite">
              {replying}
            </span>
          ) : null}
          <span className={replying ? 'sr-only' : 'block truncate text-xs text-muted'}>
            {c.contact.phone ? <bdi dir="ltr">{c.contact.phone}</bdi> : c.channel.name}
            {' · '}
            {c.assignee
              ? t('assignedTo', { name: c.assignee.name })
              : c.heldByManagement
                ? t('assignedTo', { name: t('management') })
                : t('unassigned')}
          </span>
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-1">
        {c.can.call ? (
          <IconButton
            label={t('callCustomer')}
            onClick={() => {
              if (!calls.busy) void calls.start(c);
            }}
          >
            <Phone className="size-5" aria-hidden />
          </IconButton>
        ) : null}
        {c.can.claim ? (
          <Button
            size="sm"
            variant="secondary"
            busy={claim.isPending}
            onClick={() => {
              claim.mutate(me);
            }}
          >
            {t('claim')}
          </Button>
        ) : null}
        {c.can.assign ? (
          <IconButton
            label={t('assign')}
            onClick={() => {
              setAssigning(true);
            }}
          >
            <UserPlus className="size-5" aria-hidden />
          </IconButton>
        ) : null}
        {canHand ? (
          <IconButton
            label={tw('assignToColleague')}
            onClick={() => {
              setHanding(true);
            }}
          >
            <UserRoundPlus className="size-5" aria-hidden />
          </IconButton>
        ) : null}
        {who.can('task.manage') ? (
          <IconButton
            label={tw('addFollowUp')}
            onClick={() => {
              setFollowing(true);
            }}
          >
            <CalendarPlus className="size-5" aria-hidden />
          </IconButton>
        ) : null}
        {c.can.reply ? (
          c.status === 'resolved' ? (
            <IconButton
              label={t('reopen')}
              onClick={() => {
                status.mutate('open');
              }}
            >
              <RotateCcw className="size-5" aria-hidden />
            </IconButton>
          ) : (
            <IconButton
              label={t('resolve')}
              onClick={() => {
                status.mutate('resolved');
              }}
            >
              <CheckCircle2 className="size-5" aria-hidden />
            </IconButton>
          )
        ) : null}
        <IconButton label={t('contactInfo')} onClick={onInfo} pressed={infoOpen}>
          <Info className="size-5" aria-hidden />
        </IconButton>
      </div>
      {handing ? (
        <TransferDialog
          open
          onOpenChange={setHanding}
          kind="chat"
          id={c.id}
          name={c.contact.displayName}
          onDone={() => {
            void refresh();
            onBack();
          }}
        />
      ) : null}
      {following ? (
        <TaskDialog
          open
          onOpenChange={setFollowing}
          kind="follow_up"
          conversationId={c.id}
          defaultTitle={tw('callBack', { name: c.contact.displayName })}
        />
      ) : null}
      {assigning ? (
        <AssignDialog
          c={c}
          onClose={() => {
            setAssigning(false);
          }}
        />
      ) : null}
    </header>
  );
}

function IconButton({
  label,
  onClick,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      className={cn(
        'rounded-full p-2 text-muted hover:bg-surface',
        pressed && 'bg-surface text-text',
      )}
    >
      {children}
    </button>
  );
}

function AssignDialog({ c, onClose }: { c: ConversationDetail; onClose: () => void }) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const toast = useToast();
  const refresh = useRefreshInbox();
  const [value, setValue] = useState(c.assignee?.id ?? '');
  const staff = useQuery({
    queryKey: ['inbox', 'staff'],
    queryFn: () => api<{ id: string; name: string }[]>('/inbox/staff'),
  });
  const save = useMutation({
    mutationFn: () =>
      api(`/inbox/conversations/${c.id}/assign`, { body: { assigneeId: value || null } }),
    onSuccess: () => {
      toast(t('assignedToast'));
      void refresh();
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('assignTitle')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {staff.data ? (
          <Field label={t('assignTo')}>
            {(p) => (
              <Select
                {...p}
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                }}
              >
                <option value="">{t('unassigned')}</option>
                {staff.data.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : staff.error ? (
          <ProblemNote error={staff.error} />
        ) : (
          <Spinner label={t('loading')} />
        )}
        <ProblemNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button type="submit" busy={save.isPending} disabled={!staff.data}>
            {tc('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function Messages({ c }: { c: ConversationDetail }) {
  const t = useTranslations('inbox');
  const dates = useDates();
  const me = useMe();
  const latest = useLatestMessages(c.id);
  const assignLog = useAssignmentLog(c.id, c.assignee?.id ?? (c.heldByManagement ? 'm' : null));
  const [older, setOlder] = useState<MessageView[]>([]);
  const [olderCursor, setOlderCursor] = useState<string | null | undefined>(undefined);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<unknown>(null);
  const [replyTo, setReplyTo] = useState<MessageView | null>(null);
  const [forwarding, setForwarding] = useState<MessageView | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [dropped, setDropped] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const sink = useMemo<PendingSink>(
    () => ({
      add: (p) => {
        stick.current = true;
        setPending((xs) => [...xs.filter((x) => x.m.id !== p.m.id), p]);
      },
      progress: (id, fraction) => {
        setPending((xs) => xs.map((x) => (x.m.id === id ? { ...x, progress: fraction } : x)));
      },
      done: (id) => {
        setPending((xs) => xs.filter((x) => x.m.id !== id));
      },
    }),
    [],
  );

  const all = useMemo(() => {
    const newest = latest.data?.messages ?? [];
    const seen = new Set(newest.map((m) => m.id));
    const merged = [...older.filter((m) => !seen.has(m.id)), ...newest];
    const ids = new Set(merged.map((m) => m.id));
    return [
      ...merged.map((m) => ({ m, progress: undefined as number | undefined })),
      ...pending.filter((p) => !ids.has(p.m.id)).map((p) => ({ m: p.m, progress: p.progress })),
    ];
  }, [latest.data, older, pending]);
  const byExternal = useMemo(
    () => new Map(all.filter(({ m }) => m.externalId).map(({ m }) => [m.externalId, m])),
    [all],
  );

  const cursor = olderCursor === undefined ? (latest.data?.nextBefore ?? null) : olderCursor;

  // Assignment lines sit among the messages by time, from the oldest message loaded onwards.
  const timeline = useMemo(() => {
    const oldest = all[0]?.m.createdAt;
    const events = (assignLog.data ?? []).filter((e) => !oldest || !cursor || e.at >= oldest);
    const items: (
      | { kind: 'message'; at: string; m: MessageView; progress: number | undefined }
      | { kind: 'assignment'; at: string; e: AssignmentEventView }
    )[] = [
      ...all.map(({ m, progress }) => ({ kind: 'message' as const, at: m.createdAt, m, progress })),
      ...events.map((e) => ({ kind: 'assignment' as const, at: e.at, e })),
    ];
    return items.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }, [all, assignLog.data, cursor]);

  const loadOlder = async () => {
    if (!cursor) return;
    setLoadingOlder(true);
    setOlderError(null);
    stick.current = false;
    try {
      const page = await api<MessagePage>(
        `/inbox/conversations/${c.id}/messages?before=${encodeURIComponent(cursor)}`,
      );
      setOlder((xs) => [...page.messages, ...xs]);
      setOlderCursor(page.nextBefore);
    } catch (e) {
      setOlderError(e);
    } finally {
      setLoadingOlder(false);
    }
  };

  // Stay at the bottom as messages arrive, unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [all.length]);

  const canSend = c.replyBlockedReason === null;
  let lastDay = '';
  return (
    <>
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        onDragOver={(e) => {
          if (!canSend || !e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => {
          setDragging(false);
        }}
        onDrop={(e) => {
          if (!canSend) return;
          e.preventDefault();
          setDragging(false);
          const files = Array.from(e.dataTransfer.files);
          if (files.length) setDropped(files);
        }}
        className={cn(
          'fd-wall relative min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-8',
          dragging && 'outline-2 -outline-offset-8 outline-primary outline-dashed',
        )}
        role="log"
        aria-label={t('messages')}
        tabIndex={0}
      >
        {latest.isPending ? (
          <div className="flex justify-center p-6 text-muted">
            <Spinner label={t('loading')} />
          </div>
        ) : latest.error ? (
          <ProblemNote error={latest.error} />
        ) : (
          <div className="flex flex-col gap-1.5">
            {cursor ? (
              <div className="flex justify-center">
                <Button
                  size="sm"
                  variant="secondary"
                  busy={loadingOlder}
                  onClick={() => void loadOlder()}
                >
                  {t('olderMessages')}
                </Button>
              </div>
            ) : null}
            <ProblemNote error={olderError} />
            {all.length === 0 ? (
              <p className="mx-auto rounded-lg bg-surface px-3 py-1 text-sm text-muted">
                {t('noMessages')}
              </p>
            ) : null}
            {timeline.map((item) => {
              const day = dates.dayKey(item.at);
              const divider = day !== lastDay;
              lastDay = day;
              const dayLine = divider ? (
                <p className="mx-auto my-1 rounded-lg bg-surface px-3 py-1 text-xs text-muted shadow-sm">
                  {dates.day(item.at)}
                </p>
              ) : null;
              if (item.kind === 'assignment')
                return (
                  <div key={item.e.id} className="flex flex-col gap-1.5">
                    {dayLine}
                    <AssignmentLine e={item.e} />
                  </div>
                );
              const { m, progress } = item;
              return (
                <div key={m.id} className="flex flex-col gap-1.5">
                  {dayLine}
                  <Bubble
                    m={m}
                    quoted={
                      m.replyToExternalId ? (byExternal.get(m.replyToExternalId) ?? null) : null
                    }
                    canReply={canSend}
                    canForward={me.can('conversation.reply')}
                    onReply={setReplyTo}
                    onForward={setForwarding}
                    progress={progress}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
      {c.businessApp ? <PhoneAppNote c={c} /> : null}
      <Composer
        c={c}
        replyTo={replyTo}
        clearReply={() => {
          setReplyTo(null);
        }}
        sink={sink}
        dropped={dropped}
        clearDropped={() => {
          setDropped([]);
        }}
      />
      {forwarding ? (
        <ForwardDialog
          m={forwarding}
          onClose={() => {
            setForwarding(null);
          }}
        />
      ) : null}
    </>
  );
}

/** "Assigned to Sara by Ahmed · 8 Oct 2026, 17:40", centred like WhatsApp's system lines. */
function AssignmentLine({ e }: { e: AssignmentEventView }) {
  const t = useTranslations('inbox');
  const dates = useDates();
  const who = e.to ? e.to.name : e.toManagement ? t('management') : null;
  const by = e.system ? t('systemAssign') : (e.by?.name ?? t('systemAssign'));
  const text = who
    ? e.method === 'claim' || e.method === 'reply' || e.method === 'call' || e.method === 'new_chat'
      ? t('assignLogTook', { name: who })
      : e.method === 'transfer'
        ? t('assignLogHanded', { name: who, by })
        : t('assignLogTo', { name: who, by })
    : t('assignLogQueue', { by });
  return (
    <p className="mx-auto my-0.5 max-w-[90%] rounded-lg bg-surface/90 px-3 py-1 text-center text-xs text-muted shadow-sm">
      <UserCheck className="me-1 inline size-3.5 align-[-2px]" aria-hidden />
      {text} · <time dateTime={e.at}>{dates.dateTime(e.at)}</time>
    </p>
  );
}
