'use client';

import type { TaskView } from '@flydesk/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { isoToZonedInput, useDates, zonedInputToIso } from '@/lib/format';
import { useMe } from '@/lib/me';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { useColleagues } from './transfer';

/** Managers may give a follow-up or task to someone else; consultants keep their own. */
export function useCanAssignTasks(): boolean {
  const me = useMe();
  return me.level < 3 || me.can('conversation.assign');
}

/** Create or change a follow-up or task, on its own or for a chat or lead. */
export function TaskDialog({
  open,
  onOpenChange,
  kind,
  task,
  conversationId,
  leadIntakeId,
  defaultTitle,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: 'follow_up' | 'task';
  /** Editing this one; empty: a new one. */
  task?: TaskView | null;
  conversationId?: string | null;
  leadIntakeId?: string | null;
  defaultTitle?: string;
}) {
  const t = useTranslations('workspace');
  const tc = useTranslations('common');
  const me = useMe();
  const { timeZone } = useDates();
  const notify = useToast();
  const qc = useQueryClient();
  const assign = useCanAssignTasks();
  const colleagues = useColleagues(open && assign);
  const [title, setTitle] = useState(task?.title ?? defaultTitle ?? '');
  const [notes, setNotes] = useState(task?.notes ?? '');
  const [due, setDue] = useState(task?.dueAt ? isoToZonedInput(task.dueAt, timeZone) : '');
  const [priority, setPriority] = useState<string>(task?.priority ?? 'normal');
  const [assignee, setAssignee] = useState(task?.assignee.id ?? me.id);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        title,
        notes: notes.trim() ? notes : null,
        dueAt: due ? zonedInputToIso(due, timeZone) : null,
        priority,
        assigneeId: assignee === me.id ? null : assignee,
      };
      return task
        ? api<TaskView>(`/workspace/tasks/${task.id}`, {
            method: 'PATCH',
            body: { ...body, assigneeId: assignee, version: task.version },
          })
        : api<TaskView>('/workspace/tasks', {
            body: {
              ...body,
              kind,
              conversationId: conversationId ?? null,
              leadIntakeId: leadIntakeId ?? null,
            },
          });
    },
    onSuccess: async () => {
      notify(task ? t('taskSaved') : kind === 'follow_up' ? t('followUpAdded') : t('taskAdded'));
      onOpenChange(false);
      if (!task) {
        setTitle(defaultTitle ?? '');
        setNotes('');
        setDue('');
      }
      await qc.invalidateQueries({ queryKey: ['workspace', 'tasks'] });
    },
  });
  const err = (k: string) =>
    save.error instanceof ApiError ? save.error.fieldErrors()[k] : undefined;
  const fieldErrs = save.error instanceof ApiError && Object.keys(save.error.fieldErrors()).length;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={task ? t('editTask') : kind === 'follow_up' ? t('newFollowUp') : t('newTask')}
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t('taskTitle')} error={err('title')}>
          {(p) => (
            <Input
              {...p}
              value={title}
              maxLength={200}
              placeholder={kind === 'follow_up' ? t('followUpPlaceholder') : t('taskPlaceholder')}
              onChange={(e) => {
                setTitle(e.target.value);
              }}
            />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('due')} error={err('dueAt')} hint={t('dueHelp')}>
            {(p) => (
              <Input
                {...p}
                type="datetime-local"
                value={due}
                onChange={(e) => {
                  setDue(e.target.value);
                }}
              />
            )}
          </Field>
          <Field label={t('priority')}>
            {(p) => (
              <Select
                {...p}
                value={priority}
                onChange={(e) => {
                  setPriority(e.target.value);
                }}
              >
                <option value="low">{t('priority_low')}</option>
                <option value="normal">{t('priority_normal')}</option>
                <option value="high">{t('priority_high')}</option>
              </Select>
            )}
          </Field>
        </div>
        {assign ? (
          <Field label={t('assignee')} error={err('assigneeId')}>
            {(p) => (
              <Select
                {...p}
                value={assignee}
                onChange={(e) => {
                  setAssignee(e.target.value);
                }}
              >
                <option value={me.id}>{t('me')}</option>
                {task && task.assignee.id !== me.id ? (
                  <option value={task.assignee.id}>{task.assignee.name}</option>
                ) : null}
                {colleagues.data
                  ?.filter((c) => c.id !== task?.assignee.id)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field label={t('notes')} error={err('notes')}>
          {(p) => (
            <textarea
              {...p}
              rows={3}
              maxLength={2000}
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
              }}
              className="w-full rounded-lg border border-line bg-surface p-3 text-sm focus:border-primary focus:outline-none"
            />
          )}
        </Field>
        {save.error && !fieldErrs ? <ProblemNote error={save.error} /> : null}
        <div className="flex justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {tc('cancel')}
          </Button>
          <Button type="submit" busy={save.isPending} disabled={!title.trim()}>
            {tc('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
