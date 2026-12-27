'use client';

import type { ChannelOption, StartChatResult } from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useMe } from '@/lib/me';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { useRefreshInbox } from './hooks';

/**
 * Starts (or finds) the chat with a phone number. The new chat is yours; as WhatsApp allows, the
 * first message to someone who has not written in the last 24 hours must be a template.
 */
export function NewChatDialog({
  onClose,
  onOpen,
}: {
  onClose: () => void;
  onOpen: (conversationId: string) => void;
}) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const me = useMe();
  const refresh = useRefreshInbox();
  const channels = useQuery({
    queryKey: ['inbox', 'channels'],
    queryFn: () => api<ChannelOption[]>('/inbox/channels'),
  });
  const [channel, setChannel] = useState('');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const channelId = channel || channels.data?.[0]?.id || '';
  const start = useMutation({
    mutationFn: () =>
      api<StartChatResult>('/inbox/conversations', {
        body: {
          channelAccountId: channelId,
          phone,
          ...(name.trim() ? { name: name.trim() } : {}),
        },
      }),
    onSuccess: (r) => {
      void refresh();
      onOpen(r.conversationId);
      onClose();
    },
  });
  const errors = start.error instanceof ApiError ? start.error.fieldErrors() : {};

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('newChat')}
      description={t('newChatHelp')}
    >
      {channels.isPending ? (
        <Spinner label={t('loading')} />
      ) : channels.error ? (
        <ProblemNote error={channels.error} />
      ) : channels.data.length === 0 ? (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted">{t('newChatNoNumber')}</p>
          {me.can('integration.manage') ? (
            <Link href="/settings/whatsapp" className="text-link underline">
              {t('connectHint')}
            </Link>
          ) : null}
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            start.mutate();
          }}
        >
          {channels.data.length > 1 ? (
            <Field label={t('newChatFrom')} error={errors.channelAccountId}>
              {(p) => (
                <Select
                  {...p}
                  value={channelId}
                  onChange={(e) => {
                    setChannel(e.target.value);
                  }}
                >
                  {channels.data.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.displayPhone ? `${c.name} (${c.displayPhone})` : c.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          ) : null}
          {channels.data.find((c) => c.id === channelId)?.link === 'qr' ? (
            <p className="text-sm text-muted">{t('newChatQrNote')}</p>
          ) : null}
          <Field label={t('newChatPhone')} error={errors.phone} hint={t('newChatPhoneHint')}>
            {(p) => (
              <Input
                {...p}
                type="tel"
                inputMode="tel"
                autoComplete="off"
                dir="ltr"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                }}
                placeholder="+971 50 123 4567"
                maxLength={32}
                required
              />
            )}
          </Field>
          <Field label={t('newChatName')} error={errors.name} hint={t('newChatNameHint')}>
            {(p) => (
              <Input
                {...p}
                dir="auto"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
                maxLength={120}
              />
            )}
          </Field>
          {Object.keys(errors).length ? null : <ProblemNote error={start.error} />}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button type="submit" busy={start.isPending} disabled={!phone.trim()}>
              {t('newChatStart')}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
