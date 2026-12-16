'use client';

import type { TaskView } from '@flydesk/shared';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Check, MessageCircle, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { QueryState } from '../ui/query-state';
import { TabBar } from '../ui/tabs';
import { TaskDialog, useCanAssignTasks } from '../workspace/task-dialog';

const VIEWS = ['open', 'overdue', 'today', 'upcoming', 'done'] as const;
type View = (typeof VIEWS)[number];

/** Follow-ups (calls back to a customer) and tasks (anything else), each on its own page. */
export function TasksPage({ kind }: { kind: 'follow_up' | 'task' }) {
  const t = useTranslations('workspace');
  const tc = useTranslations('common');
  const me = useMe();
  const params = useSearchParams();
  const first = params.get('view');
  const [view, setView] = useState<View>(VIEWS.includes(first as View) ? (first as View) : 'open');
  const team = useCanAssignTasks();
  const [whose, setWhose] = useState<'mine' | 'team'>('mine');
  const [editing, setEditing] = useState<TaskView | null>(null);
  const [creating, setCreating] = useState(false);
  const q = useInfiniteQuery({
    queryKey: ['workspace', 'tasks', kind, view, whose],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      const s = new URLSearchParams({ kind, view, page: String(pageParam) });
      if (whose === 'mine') s.set('assigneeId', me.id);
      return api<{ rows: TaskView[]; more: boolean }>(`/workspace/tasks?${s.toString()}`);
    },
    getNextPageParam: (last, all) => (last.more ? all.length + 1 : undefined),
  });
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  return (
    <Page
      title={kind === 'follow_up' ? t('followUps') : t('tasks')}
      permission="task.read"
      actions={
        me.can('task.manage') ? (
          <Button
            onClick={() => {
              setCreating(true);
            }}
          >
            <Plus className="size-4" aria-hidden />
            {kind === 'follow_up' ? t('newFollowUp') : t('newTask')}
          </Button>
        ) : null
      }
    >
      <p className="-mt-3 text-sm text-muted">
        {kind === 'follow_up' ? t('followUpsHelp') : t('tasksHelp')}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <TabBar
          label={t('show')}
          value={view}
          onChange={setView}
          tabs={VIEWS.map((v) => ({ key: v, label: t(`view_${v}`) }))}
        />
        {team ? (
          <TabBar
            label={t('whose')}
            value={whose}
            onChange={setWhose}
            tabs={[
              { key: 'mine', label: t('mine') },
              { key: 'team', label: t('team') },
            ]}
          />
        ) : null}
      </div>
      <QueryState
        query={q}
        empty={
          rows.length === 0 ? (
            <p className="py-10 text-center text-muted">
              {kind === 'follow_up' ? t('noFollowUps') : t('noTasks')}
            </p>
          ) : undefined
        }
      >
        <ul className="flex flex-col gap-2">
          {rows.map((r) => (
            <TaskRow
              key={r.id}
              task={r}
              showAssignee={whose === 'team'}
              onEdit={() => {
                setEditing(r);
              }}
            />
          ))}
        </ul>
        {q.hasNextPage ? (
          <Button
            variant="secondary"
            className="self-center"
            busy={q.isFetchingNextPage}
            onClick={() => void q.fetchNextPage()}
          >
            {tc('loadMore')}
          </Button>
        ) : null}
      </QueryState>
      {creating ? <TaskDialog open={creating} onOpenChange={setCreating} kind={kind} /> : null}
      {editing ? (
        <TaskDialog
          key={editing.id}
          open
          onOpenChange={(o) => {
            if (!o) setEditing(null);
          }}
          kind={kind}
          task={editing}
        />
      ) : null}
    </Page>
  );
}

function TaskRow({
  task,
  showAssignee,
  onEdit,
}: {
  task: TaskView;
  showAssignee: boolean;
  onEdit: () => void;
}) {
  const t = useTranslations('workspace');
  const d = useDates();
  const notify = useToast();
  const qc = useQueryClient();
  const status = useMutation({
    mutationFn: (s: 'open' | 'done') =>
      api<TaskView>(`/workspace/tasks/${task.id}`, {
        method: 'PATCH',
        body: { status: s, version: task.version },
      }),
    onSuccess: (_r, s) => {
      notify(s === 'done' ? t('markedDone') : t('reopened'));
      return qc.invalidateQueries({ queryKey: ['workspace', 'tasks'] });
    },
    onError: (e) => {
      notify(e.message, 'danger');
    },
  });
  const remove = useMutation({
    mutationFn: () => api<undefined>(`/workspace/tasks/${task.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      notify(t('deleted'));
      return qc.invalidateQueries({ queryKey: ['workspace', 'tasks'] });
    },
    onError: (e) => {
      notify(e.message, 'danger');
    },
  });
  const done = task.status !== 'open';
  return (
    <li>
      <Card className="flex flex-wrap items-start gap-3 p-3">
        {task.can.edit ? (
          <button
            type="button"
            aria-label={done ? t('reopen') : t('markDone')}
            disabled={status.isPending}
            onClick={() => {
              status.mutate(done ? 'open' : 'done');
            }}
            className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border ${done ? 'border-success bg-success text-white' : 'border-line hover:border-primary'}`}
          >
            {done ? <Check className="size-4" aria-hidden /> : null}
          </button>
        ) : null}
        <div className="min-w-0 flex-1">
          <p className={`font-medium ${done ? 'text-muted line-through' : ''}`}>{task.title}</p>
          {task.notes ? (
            <p className="mt-0.5 text-sm whitespace-pre-line text-muted">{task.notes}</p>
          ) : null}
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted">
            {task.dueAt ? (
              <span
                className={`inline-flex items-center gap-1 ${task.overdue ? 'text-danger' : ''}`}
              >
                <CalendarClock className="size-3.5" aria-hidden />
                {d.dateTime(task.dueAt)}
                {task.overdue ? ` · ${t('overdue')}` : ''}
              </span>
            ) : (
              <span>{t('noDue')}</span>
            )}
            {task.priority === 'high' ? <Badge tone="danger">{t('priority_high')}</Badge> : null}
            {task.priority === 'low' ? <Badge>{t('priority_low')}</Badge> : null}
            {showAssignee ? <Badge tone="primary">{task.assignee.name}</Badge> : null}
            {task.contact ? (
              <span className="font-medium text-text">{task.contact.name}</span>
            ) : null}
            {task.conversationId ? (
              <Link
                href={`/inbox?c=${task.conversationId}`}
                className="inline-flex items-center gap-1 text-link"
              >
                <MessageCircle className="size-3.5" aria-hidden />
                {t('openChat')}
              </Link>
            ) : null}
          </div>
        </div>
        {task.can.edit ? (
          <div className="flex gap-1">
            {done ? (
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('reopen')}
                onClick={() => {
                  status.mutate('open');
                }}
              >
                <RotateCcw className="size-4" aria-hidden />
              </Button>
            ) : (
              <Button size="sm" variant="ghost" aria-label={t('editTask')} onClick={onEdit}>
                <Pencil className="size-4" aria-hidden />
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('delete')}
              busy={remove.isPending}
              onClick={() => {
                remove.mutate();
              }}
            >
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </div>
        ) : null}
      </Card>
    </li>
  );
}
