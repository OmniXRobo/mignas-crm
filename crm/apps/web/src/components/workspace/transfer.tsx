'use client';

import type { ColleagueOption, TransferResult } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';

/** Colleagues a chat or lead may be handed to (active staff, never the hidden Founder). */
export function useColleagues(enabled: boolean) {
  return useQuery({
    queryKey: ['workspace', 'colleagues'],
    queryFn: () => api<ColleagueOption[]>('/workspace/colleagues'),
    enabled,
    staleTime: 60_000,
  });
}

/**
 * "Assign to Colleague": pick a colleague, add an optional note; the colleague is told on the
 * bell and the hand-over is kept in the assignment history (ADR 0062).
 */
export function TransferDialog({
  open,
  onOpenChange,
  kind,
  id,
  name,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: 'chat' | 'lead';
  id: string;
  /** The customer, for the title. */
  name: string;
  onDone?: (r: TransferResult) => void;
}) {
  const t = useTranslations('workspace');
  const tc = useTranslations('common');
  const notify = useToast();
  const qc = useQueryClient();
  const colleagues = useColleagues(open);
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const send = useMutation({
    mutationFn: () =>
      api<TransferResult>(
        kind === 'chat'
          ? `/workspace/conversations/${id}/transfer`
          : `/workspace/leads/${id}/transfer`,
        { body: { toUserId: to, note } },
      ),
    onSuccess: async (r) => {
      notify(t('transferred', { name: r.toUser.name }));
      onOpenChange(false);
      setTo('');
      setNote('');
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['inbox'] }),
        qc.invalidateQueries({ queryKey: ['workspace', 'leads'] }),
        qc.invalidateQueries({ queryKey: ['lead-register'] }),
      ]);
      onDone?.(r);
    },
  });
  const toError = send.error instanceof ApiError ? send.error.fieldErrors().toUserId : undefined;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('transferTitle', { name })}
      description={kind === 'chat' ? t('transferChatHelp') : t('transferLeadHelp')}
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (to) send.mutate();
        }}
      >
        <Field label={t('colleague')} error={toError}>
          {(p) => (
            <Select
              {...p}
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
              }}
              disabled={colleagues.isPending}
            >
              <option value="">
                {colleagues.isPending ? tc('loading') : t('chooseColleague')}
              </option>
              {colleagues.data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.department ? `${c.name} · ${c.department}` : c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('transferNote')} hint={t('transferNoteHelp')}>
          {(p) => (
            <textarea
              {...p}
              rows={3}
              maxLength={1000}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
              }}
              className="w-full rounded-lg border border-line bg-surface p-3 text-sm focus:border-primary focus:outline-none"
            />
          )}
        </Field>
        {colleagues.error ? <ProblemNote error={colleagues.error} /> : null}
        {send.error && !toError ? <ProblemNote error={send.error} /> : null}
        <div className="flex justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {tc('cancel')}
          </Button>
          <Button type="submit" busy={send.isPending} disabled={!to}>
            {t('transfer')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
