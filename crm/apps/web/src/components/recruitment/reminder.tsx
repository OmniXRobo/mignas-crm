'use client';

import type {
  ChannelOption,
  InterviewReminderResult,
  InterviewView,
  SendTemplateRequest,
} from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useContext, useMemo, useState } from 'react';
import { api, ApiError, upload } from '@/lib/api';
import { MeContext, useMe } from '@/lib/me';
import { type TemplateSend, TemplateDialog } from '../inbox/templates';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { useRefreshRecruitment } from './shared';

/**
 * Sends the candidate an approved WhatsApp template about their interview (ADR 0022), with the
 * date, time, place and job filled in where the template's variables are named for them.
 */
export function ReminderButton({
  iv,
  candidate,
}: {
  iv: InterviewView;
  candidate: { fullName: string; phone: string | null };
}) {
  const t = useTranslations('recruitment');
  const me = useMe();
  const [open, setOpen] = useState(false);
  if (iv.status !== 'scheduled' || !candidate.phone || !me.can('conversation.reply')) return null;
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        onClick={() => {
          setOpen(true);
        }}
      >
        <MessageCircle className="size-4" aria-hidden />
        {t('remindOnWhatsApp')}
      </Button>
      {open ? (
        <ReminderFlow
          iv={iv}
          candidateName={candidate.fullName}
          onClose={() => {
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}

function ReminderFlow({
  iv,
  candidateName,
  onClose,
}: {
  iv: InterviewView;
  candidateName: string;
  onClose: () => void;
}) {
  const t = useTranslations('recruitment');
  const ti = useTranslations('inbox');
  const tc = useTranslations('common');
  const me = useMe();
  const f = useFormatter();
  const timeZone = useContext(MeContext)?.preferences.timezone ?? 'Asia/Dubai';
  const toast = useToast();
  const refresh = useRefreshRecruitment();
  const channels = useQuery({
    queryKey: ['inbox', 'channels'],
    queryFn: () => api<ChannelOption[]>('/inbox/channels'),
  });
  const [picked, setPicked] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const channelId = picked || channels.data?.[0]?.id || '';

  const hints = useMemo(() => {
    const at = new Date(iv.startsAt);
    const date = f.dateTime(at, { dateStyle: 'full', timeZone });
    const time = f.dateTime(at, { timeStyle: 'short', timeZone });
    const place = iv.mode === 'video' ? (iv.videoUrl ?? '') : (iv.location ?? '');
    return {
      date,
      interview_date: date,
      day: date,
      time,
      interview_time: time,
      job: iv.job.title,
      job_title: iv.job.title,
      position: iv.job.title,
      role: iv.job.title,
      location: place,
      place,
      venue: place,
      address: place,
      link: iv.videoUrl ?? '',
      meeting_link: iv.videoUrl ?? '',
      video_link: iv.videoUrl ?? '',
      round: iv.round,
    };
  }, [f, iv, timeZone]);

  const send = useMutation({
    mutationFn: (s: TemplateSend) => {
      const data: SendTemplateRequest = {
        clientId: crypto.randomUUID(),
        templateId: s.template.id,
        header: s.header,
        body: s.body,
        buttons: s.buttons,
        ...(s.location ? { location: s.location } : {}),
      };
      const fd = new FormData();
      fd.set('channelAccountId', channelId);
      fd.set('data', JSON.stringify(data));
      if (s.file) fd.set('file', s.file);
      return upload<InterviewReminderResult>(
        `/recruitment/interviews/${iv.id}/whatsapp-reminder`,
        fd,
      );
    },
    onSuccess: async (r) => {
      await refresh();
      if (r.status === 'failed') toast(t('reminderFailed', { reason: r.error ?? '' }), 'danger');
      else toast(t('reminderSent'));
    },
    onError: (e) => {
      const field = e instanceof ApiError ? Object.values(e.fieldErrors())[0] : undefined;
      toast(field ?? e.message, 'danger');
    },
  });

  const many = (channels.data?.length ?? 0) > 1;
  if (channels.data?.length && (!many || confirmed))
    return (
      <TemplateDialog
        source={{
          channelId,
          listPath: `/inbox/channels/${channelId}/templates`,
          cacheKey: `channel:${channelId}`,
          firstName: candidateName.trim().split(/\s+/)[0] ?? '',
          hints,
        }}
        onSend={(s) => {
          send.mutate(s);
        }}
        onClose={onClose}
      />
    );

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('remindOnWhatsApp')}
      description={t('remindHelp', { name: candidateName })}
    >
      {channels.isPending ? (
        <Spinner />
      ) : channels.error ? (
        <ProblemNote error={channels.error} />
      ) : channels.data.length === 0 ? (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted">{ti('newChatNoNumber')}</p>
          {me.can('integration.manage') ? (
            <Link href="/settings/whatsapp" className="text-link underline">
              {ti('connectHint')}
            </Link>
          ) : null}
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setConfirmed(true);
          }}
        >
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            {ti('newChatFrom')}
            <Select
              value={channelId}
              onChange={(e) => {
                setPicked(e.target.value);
              }}
            >
              {channels.data.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayPhone ? `${c.name} (${c.displayPhone})` : c.name}
                </option>
              ))}
            </Select>
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button type="submit">{t('reminderNext')}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
