'use client';

import type {
  ChannelCheck,
  MyWhatsAppNumber,
  MyWhatsAppStatus,
  MyWhatsAppView,
  TeamWhatsAppRow,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle, RefreshCw, ShieldCheck, Smartphone, Stethoscope } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { api } from '@/lib/api';
import { runEmbeddedSignup, SignupError } from '@/lib/embedded-signup';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { MyQrSection } from '../whatsapp-qr/my-section';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';

export const MY_WA_KEY = ['whatsapp', 'mine'];

const TONE: Record<MyWhatsAppStatus, 'success' | 'primary' | 'warning' | 'danger'> = {
  connected: 'success',
  synchronizing: 'primary',
  disconnected: 'warning',
  error: 'danger',
};

export function StatusBadge({ status }: { status: MyWhatsAppStatus }) {
  const t = useTranslations('myWhatsapp');
  return <Badge tone={TONE[status]}>{t(`status_${status}`)}</Badge>;
}

/** Meta's popup, then the API links the number to whoever connected it. */
export function useConnectWhatsApp(view: MyWhatsAppView | undefined) {
  const t = useTranslations('myWhatsapp');
  const notify = useToast();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      if (!view?.signup) throw new SignupError('sdk');
      const r = await runEmbeddedSignup(view.signup);
      return api<{ id: string; check: ChannelCheck }>('/whatsapp/mine/connect', { body: r });
    },
    onSuccess: async (r) => {
      notify(
        r.check.ok ? t('connected') : t('connectedWithProblem'),
        r.check.ok ? 'success' : 'danger',
      );
      await qc.invalidateQueries({ queryKey: MY_WA_KEY });
      await qc.invalidateQueries({ queryKey: ['inbox'] });
    },
  });
}

/**
 * My WhatsApp (ADR 0062): a consultant connects their own WhatsApp Business app number with
 * Meta's official Embedded Signup (coexistence), sees its state, checks it and reconnects. No
 * tokens or ids to type: the Meta app itself is set up once by an administrator.
 */
export function MyWhatsAppPage() {
  const t = useTranslations('myWhatsapp');
  const tw = useTranslations('whatsapp');
  const me = useMe();
  const q = useQuery({
    queryKey: MY_WA_KEY,
    queryFn: () => api<MyWhatsAppView>('/whatsapp/mine'),
    refetchInterval: (query) =>
      query.state.data?.numbers.some((n) => n.status === 'synchronizing') ? 15_000 : 60_000,
  });
  const connect = useConnectWhatsApp(q.data);
  const signupError =
    connect.error instanceof SignupError ? tw(`signup_${connect.error.reason}`) : null;
  const view = q.data;
  return (
    <Page
      title={t('title')}
      permission="conversation.reply"
      actions={
        <Link
          href="/inbox"
          className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-surface2 px-4 text-sm font-medium"
        >
          <MessageCircle className="size-4" aria-hidden />
          {t('openChats')}
        </Link>
      }
    >
      <MyQrSection />
      <QueryState query={q}>
        {view ? (
          <>
            {view.numbers.length === 0 ? (
              <Card className="flex flex-col gap-4">
                <div className="flex items-start gap-3">
                  <Smartphone className="mt-1 size-6 text-link" aria-hidden />
                  <div>
                    <h2 className="text-lg font-semibold">{t('connectTitle')}</h2>
                    <p className="mt-1 text-sm text-muted">{t('connectHelp')}</p>
                  </div>
                </div>
                <ol className="ms-5 list-decimal space-y-1 text-sm">
                  <li>{t('step1')}</li>
                  <li>{t('step2')}</li>
                  <li>{t('step3')}</li>
                  <li>{t('step4')}</li>
                  <li>{t('step5')}</li>
                </ol>
                {view.signup ? (
                  <Button
                    className="self-start"
                    busy={connect.isPending}
                    onClick={() => {
                      connect.mutate();
                    }}
                  >
                    <Smartphone className="size-4" aria-hidden />
                    {t('connect')}
                  </Button>
                ) : (
                  <p className="rounded-lg bg-surface2 p-3 text-sm text-muted">
                    {t('notConfigured')}
                  </p>
                )}
                <p className="flex items-start gap-2 text-xs text-muted">
                  <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
                  {t('privacy')}
                </p>
              </Card>
            ) : (
              <div className="flex flex-col gap-3">
                {view.numbers.map((n) => (
                  <NumberCard
                    key={n.id}
                    number={n}
                    canReconnect={Boolean(view.signup)}
                    reconnecting={connect.isPending}
                    onReconnect={() => {
                      connect.mutate();
                    }}
                  />
                ))}
              </div>
            )}
            {signupError ? <p className="text-sm text-danger">{signupError}</p> : null}
            {connect.error && !signupError ? <ProblemNote error={connect.error} /> : null}
            {view.mainNumbers.length ? (
              <section className="flex flex-col gap-2">
                <h2 className="text-sm font-medium text-muted">{t('mainNumbers')}</h2>
                <p className="text-sm text-muted">{t('mainNumbersHelp')}</p>
                <ul className="flex flex-wrap gap-2">
                  {view.mainNumbers.map((m) => (
                    <li key={m.id}>
                      <Badge>
                        {m.name}
                        {m.displayPhone ? ` · ${m.displayPhone}` : ''}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        ) : null}
      </QueryState>
      {me.can('conversation.assign') ? <TeamNumbers /> : null}
    </Page>
  );
}

function NumberCard({
  number: n,
  canReconnect,
  reconnecting,
  onReconnect,
}: {
  number: MyWhatsAppNumber;
  canReconnect: boolean;
  reconnecting: boolean;
  onReconnect: () => void;
}) {
  const t = useTranslations('myWhatsapp');
  const d = useDates();
  const notify = useToast();
  const qc = useQueryClient();
  const check = useMutation({
    mutationFn: () =>
      api<{ check: ChannelCheck; number: MyWhatsAppNumber }>(`/whatsapp/mine/${n.id}/check`, {
        method: 'POST',
      }),
    onSuccess: async (r) => {
      notify(r.check.ok ? t('checkOk') : t('checkFailed'), r.check.ok ? 'success' : 'danger');
      await qc.invalidateQueries({ queryKey: MY_WA_KEY });
    },
  });
  const sync = useMutation({
    mutationFn: () => api<MyWhatsAppNumber>(`/whatsapp/mine/${n.id}/sync`, { method: 'POST' }),
    onSuccess: async () => {
      notify(t('syncAsked'));
      await qc.invalidateQueries({ queryKey: MY_WA_KEY });
    },
  });
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">{n.name}</h2>
            <StatusBadge status={n.status} />
          </div>
          {n.displayPhone ? (
            <p className="text-sm text-muted" dir="ltr">
              {n.displayPhone}
            </p>
          ) : null}
        </div>
        <Link href="/inbox" className="text-sm text-link">
          {t('chatsCount', { count: n.chats })}
          {n.unread ? ` · ${t('unreadCount', { count: n.unread })}` : ''}
        </Link>
      </div>
      {n.problem ? (
        <p className="rounded-lg bg-surface2 p-3 text-sm text-danger">{n.problem}</p>
      ) : null}
      {n.status === 'synchronizing' && n.historyProgress !== null ? (
        <div>
          <p className="mb-1 text-sm text-muted">
            {t('historyProgress', { percent: n.historyProgress })}
          </p>
          <div className="h-2 overflow-hidden rounded-full bg-surface2">
            <div className="h-full bg-primary" style={{ width: `${n.historyProgress}%` }} />
          </div>
        </div>
      ) : null}
      <dl className="grid gap-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-muted">{t('linkedAt')}</dt>
          <dd>{n.linkedAt ? d.dateTime(n.linkedAt) : '—'}</dd>
        </div>
        <div>
          <dt className="text-muted">{t('contacts')}</dt>
          <dd>{n.contactsSynced ? t('contactsSynced') : t('contactsPending')}</dd>
        </div>
        <div>
          <dt className="text-muted">{t('lastCheck')}</dt>
          <dd>{n.lastCheckAt ? d.relative(n.lastCheckAt) : t('neverChecked')}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          busy={check.isPending}
          onClick={() => {
            check.mutate();
          }}
        >
          <Stethoscope className="size-4" aria-hidden />
          {t('check')}
        </Button>
        {canReconnect && (n.status === 'disconnected' || n.status === 'error') ? (
          <Button busy={reconnecting} onClick={onReconnect}>
            <Smartphone className="size-4" aria-hidden />
            {t('reconnect')}
          </Button>
        ) : null}
        {n.canSync ? (
          <Button
            variant="secondary"
            busy={sync.isPending}
            onClick={() => {
              sync.mutate();
            }}
          >
            <RefreshCw className="size-4" aria-hidden />
            {t('syncAgain')}
          </Button>
        ) : null}
      </div>
      {check.error ? <ProblemNote error={check.error} /> : null}
      {sync.error ? <ProblemNote error={sync.error} /> : null}
    </Card>
  );
}

/** Admins and managers: every consultant's number and how it is doing. */
function TeamNumbers() {
  const t = useTranslations('myWhatsapp');
  const d = useDates();
  const q = useQuery({
    queryKey: ['whatsapp', 'team'],
    queryFn: () => api<TeamWhatsAppRow[]>('/whatsapp/team'),
    refetchInterval: 60_000,
  });
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold">{t('teamTitle')}</h2>
        <p className="text-sm text-muted">{t('teamHelp')}</p>
      </div>
      <QueryState
        query={q}
        empty={
          q.data?.length === 0 ? <p className="text-sm text-muted">{t('teamEmpty')}</p> : undefined
        }
      >
        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-surface2 text-start text-muted">
              <tr>
                <th className="p-2 text-start font-medium">{t('consultant')}</th>
                <th className="p-2 text-start font-medium">{t('number')}</th>
                <th className="p-2 text-start font-medium">{t('state')}</th>
                <th className="p-2 text-end font-medium">{t('awaiting')}</th>
                <th className="p-2 text-end font-medium">{t('unreadHead')}</th>
                <th className="p-2 text-end font-medium">{t('sent7d')}</th>
                <th className="p-2 text-end font-medium">{t('received7d')}</th>
                <th className="p-2 text-start font-medium">{t('lastMessage')}</th>
              </tr>
            </thead>
            <tbody>
              {q.data?.map((r) => (
                <tr key={r.id} className="border-t border-line">
                  <td className="p-2">{r.owner?.name ?? '—'}</td>
                  <td className="p-2">
                    <span className="block">{r.name}</span>
                    {r.displayPhone ? (
                      <span className="text-xs text-muted" dir="ltr">
                        {r.displayPhone}
                      </span>
                    ) : null}
                  </td>
                  <td className="p-2">
                    <StatusBadge status={r.status} />
                    {r.problem ? <p className="mt-1 text-xs text-danger">{r.problem}</p> : null}
                  </td>
                  <td
                    className={`p-2 text-end tabular-nums ${r.awaitingReply ? 'text-warning' : ''}`}
                  >
                    {r.awaitingReply}
                  </td>
                  <td className="p-2 text-end tabular-nums">{r.unread}</td>
                  <td className="p-2 text-end tabular-nums">{r.sent7d}</td>
                  <td className="p-2 text-end tabular-nums">{r.received7d}</td>
                  <td className="p-2 text-muted">
                    {r.lastMessageAt ? d.relative(r.lastMessageAt) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </QueryState>
    </section>
  );
}
