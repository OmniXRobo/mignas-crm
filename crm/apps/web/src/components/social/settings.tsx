'use client';

import {
  GEMINI_DEFAULT_MODEL,
  GEMINI_FREE_TIER_MODELS,
  isGeminiFreeTierModel,
  type MetaCheckView,
  type SocialReconnectView,
  SOCIAL_AI_DEFAULTS,
  SOCIAL_PLATFORM_INFO,
  SOCIAL_PLATFORMS,
  type SocialAccountView,
  type SocialAiSettingsView,
  type SocialMetaConnectView,
  type SocialMetaPagesView,
  type SocialPlatform,
  type SocialSetupView,
  type SocialTextProvider,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Copy,
  KeyRound,
  Link2Off,
  LogIn,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { Switch } from '../ui/switch';
import { PLATFORM_LABEL, PlatformIcon } from './platform';

const KEY = ['social', 'setup'] as const;

function fieldError(error: unknown, path: string): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  return error.problem.errors?.find((e) => e.path === path)?.message;
}

/**
 * Settings > Social media (ADR 0047): which platforms the business connects, what each platform's
 * API allows, the business's own developer apps, and the AI used for posts.
 */
export function SocialSettingsPage() {
  const t = useTranslations('socialSettings');
  const params = useSearchParams();
  const setup = useQuery({ queryKey: KEY, queryFn: () => api<SocialSetupView>('/social/setup') });
  const connected = params.get('connected');
  const error = params.get('error');

  return (
    <Page title={t('title')} permission="social_account.manage">
      <p className="-mt-3 text-sm text-muted">{t('help')}</p>
      {connected ? (
        <p
          role="status"
          className="rounded-lg border border-line bg-surface2 p-3 text-sm text-success"
        >
          {t('connectedNotice', {
            platform:
              (PLATFORM_LABEL as Record<string, string | undefined>)[connected] ?? connected,
          })}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-lg border border-danger p-3 text-sm text-danger">
          {t('connectError', { reason: error })}
        </p>
      ) : null}
      {setup.isPending ? (
        <Spinner label={t('loading')} />
      ) : setup.error ? (
        <ProblemNote error={setup.error} />
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            {SOCIAL_PLATFORMS.map((p) => (
              <PlatformCard key={p} platform={p} setup={setup.data} />
            ))}
          </div>
          <AiCard ai={setup.data.ai} />
        </>
      )}
    </Page>
  );
}

function PlatformCard({ platform, setup }: { platform: SocialPlatform; setup: SocialSetupView }) {
  const t = useTranslations('socialSettings');
  const info = SOCIAL_PLATFORM_INFO[platform];
  const accounts = setup.accounts.filter((a) => a.platform === platform);
  const app = setup.apps.find((a) => a.platform === platform);
  const [metaOpen, setMetaOpen] = useState(false);
  const [appOpen, setAppOpen] = useState(false);
  const start = useMutation({
    mutationFn: () => api<{ url: string }>(`/social/oauth/${platform}/start`, { method: 'POST' }),
    onSuccess: (r) => {
      window.location.assign(r.url);
    },
  });

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-start gap-3">
        <PlatformIcon platform={platform} className="size-8 text-xs" />
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold">{PLATFORM_LABEL[platform]}</h2>
          <div className="mt-1 flex flex-wrap gap-1">
            <Badge tone={info.dms ? 'success' : 'neutral'}>
              {info.dms ? t('can.dms') : t('cannot.dms')}
            </Badge>
            <Badge tone={info.comments ? 'success' : 'neutral'}>
              {info.comments ? t('can.comments') : t('cannot.comments')}
            </Badge>
            <Badge tone={info.publish ? 'success' : 'neutral'}>
              {info.publish ? t('can.publish') : t('cannot.publish')}
            </Badge>
          </div>
        </div>
      </div>
      <p className="text-sm text-muted">{t(`limit.${info.limitKey}`)}</p>
      {info.publish ? (
        <p className="text-xs text-muted" dir="ltr">
          {t('imageSize', { w: info.image.width, h: info.image.height })}
        </p>
      ) : null}

      {accounts.length ? (
        <ul className="flex flex-col divide-y divide-line">
          {accounts.map((a) => (
            <AccountRow key={a.id} account={a} canManage={setup.can.manage} />
          ))}
        </ul>
      ) : info.connect !== 'unavailable' ? (
        <p className="text-sm text-muted">{t('notConnected')}</p>
      ) : null}

      {setup.can.manage ? (
        <div className="flex flex-wrap gap-2">
          {info.connect === 'meta_page' ? (
            <Button
              variant="secondary"
              onClick={() => {
                setMetaOpen(true);
              }}
            >
              <Plus className="size-4" aria-hidden />
              {t('connectPage')}
            </Button>
          ) : null}
          {info.connect === 'via_facebook' ? (
            <p className="text-sm text-muted">{t('viaFacebook')}</p>
          ) : null}
          {info.connect === 'oauth' ? (
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  setAppOpen(true);
                }}
              >
                <KeyRound className="size-4" aria-hidden />
                {app ? t('editApp') : t('addApp')}
              </Button>
              {app ? (
                <Button
                  busy={start.isPending}
                  onClick={() => {
                    start.mutate();
                  }}
                >
                  <LogIn className="size-4" aria-hidden />
                  {t('signIn', { platform: PLATFORM_LABEL[platform] })}
                </Button>
              ) : null}
            </>
          ) : null}
          {info.connect === 'unavailable' ? (
            <Badge tone="warning">{t('notAvailable')}</Badge>
          ) : null}
        </div>
      ) : null}
      {start.error ? <ProblemNote error={start.error} /> : null}
      {metaOpen ? (
        <MetaDialog
          onClose={() => {
            setMetaOpen(false);
          }}
        />
      ) : null}
      {appOpen ? (
        <AppDialog
          platform={platform as 'linkedin' | 'x' | 'youtube'}
          clientId={app?.clientId ?? ''}
          redirectUrl={setup.redirectUrls[platform] ?? ''}
          onClose={() => {
            setAppOpen(false);
          }}
        />
      ) : null}
    </Card>
  );
}

function AccountRow({ account, canManage }: { account: SocialAccountView; canManage: boolean }) {
  const t = useTranslations('socialSettings');
  const d = useDates();
  const qc = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const meta = account.platform === 'facebook' || account.platform === 'instagram';
  const tokenTrouble =
    account.platform === 'facebook' &&
    (account.authFailed ||
      (account.tokenExpiresAt !== null &&
        new Date(account.tokenExpiresAt).getTime() < Date.now() + 7 * 24 * 60 * 60_000));
  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      api(`/social/setup/accounts/${account.id}`, { method: 'PATCH', body: { enabled } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });
  // Both refresh the list: a pass clears the account's old error, a refusal shows it.
  const check = useMutation({
    mutationFn: () =>
      api<MetaCheckView>(`/social/setup/accounts/${account.id}/check`, { method: 'POST' }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });
  const reconnectSaved = useMutation({
    mutationFn: () =>
      api<SocialReconnectView>(`/social/setup/accounts/${account.id}/reconnect`, {
        method: 'POST',
      }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });
  const disconnect = useMutation({
    mutationFn: () => api(`/social/setup/accounts/${account.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setLeaving(false);
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });
  return (
    <li className="flex flex-col gap-1 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
          {account.name}
          {account.handle ? <span className="ms-1 text-muted">{account.handle}</span> : null}
        </span>
        <Badge tone={account.receiving ? 'success' : account.authFailed ? 'danger' : 'warning'}>
          {account.receiving
            ? t('receiving')
            : !account.enabled
              ? t('paused')
              : account.authFailed
                ? t('signInFailed')
                : t('notReceiving')}
        </Badge>
        {canManage ? (
          <>
            <Switch
              checked={account.enabled}
              disabled={toggle.isPending}
              onCheckedChange={(v) => {
                toggle.mutate(v);
              }}
              label={t('enabled')}
            />
            {meta && account.enabled ? (
              <Button
                variant="ghost"
                size="sm"
                busy={check.isPending}
                onClick={() => {
                  check.mutate();
                }}
              >
                <ShieldCheck className="size-4" aria-hidden />
                {t('check.run')}
              </Button>
            ) : null}
            {meta ? (
              <Button
                variant={
                  account.platform === 'instagram' && account.authFailed ? 'primary' : 'ghost'
                }
                size="sm"
                busy={reconnectSaved.isPending}
                onClick={() => {
                  reconnectSaved.mutate();
                }}
              >
                <RefreshCw className="size-4" aria-hidden />
                {account.platform === 'instagram' ? t('reconnect') : t('reconnectSaved')}
              </Button>
            ) : null}
            {account.platform === 'facebook' ? (
              <Button
                variant={tokenTrouble ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => {
                  setReconnecting(true);
                }}
              >
                <KeyRound className="size-4" aria-hidden />
                {t('reconnectTitle')}
              </Button>
            ) : null}
            {account.platform !== 'instagram' ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setLeaving(true);
                }}
              >
                <Link2Off className="size-4" aria-hidden />
                {t('disconnect')}
              </Button>
            ) : null}
          </>
        ) : null}
      </div>
      {account.tokenExpiresAt ? (
        <p className="text-xs text-muted">
          {t('tokenUntil', { when: d.dateTime(account.tokenExpiresAt) })}
        </p>
      ) : null}
      {account.verifiedAt && !account.lastError ? (
        <p className="text-xs text-muted">
          {t('verifiedAt', { when: d.dateTime(account.verifiedAt) })}
        </p>
      ) : null}
      {account.lastError ? (
        <p className="text-xs text-danger" dir="auto">
          {account.lastError}
        </p>
      ) : null}
      {account.platform === 'instagram' && account.authFailed && canManage ? (
        <p className="text-xs text-warning">{t('igAuthHint')}</p>
      ) : null}
      {reconnectSaved.data ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-success" role="status">
            {t('reconnected')}{' '}
            {reconnectSaved.data.holdsResolved
              ? t('holdsLifted', { count: reconnectSaved.data.holdsResolved })
              : ''}
          </p>
          {account.platform === 'facebook' ? (
            <MetaCheckReport report={reconnectSaved.data.check} />
          ) : null}
          {reconnectSaved.data.instagram ? (
            <MetaCheckReport report={reconnectSaved.data.instagram} />
          ) : null}
        </div>
      ) : null}
      {reconnectSaved.error ? <ProblemNote error={reconnectSaved.error} /> : null}
      {tokenTrouble && canManage ? (
        <p className="text-xs text-warning">{t('reconnectHint')}</p>
      ) : null}
      {reconnecting ? (
        <MetaDialog
          pageId={account.externalId}
          onClose={() => {
            setReconnecting(false);
          }}
        />
      ) : null}
      {check.data ? <MetaCheckReport report={check.data} /> : null}
      {check.error ? <ProblemNote error={check.error} /> : null}
      {leaving ? (
        <Dialog
          open
          title={t('disconnectTitle')}
          onOpenChange={(o) => {
            if (!o) setLeaving(false);
          }}
        >
          <p className="text-sm">{t('disconnectBody')}</p>
          {disconnect.error ? <ProblemNote error={disconnect.error} /> : null}
          <div className="mt-4 flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setLeaving(false);
              }}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="danger"
              busy={disconnect.isPending}
              onClick={() => {
                disconnect.mutate();
              }}
            >
              {t('disconnect')}
            </Button>
          </div>
        </Dialog>
      ) : null}
    </li>
  );
}

/**
 * Connect or reconnect a Facebook Page (ADR 0056). The token box comes first and is a plain text
 * area, so a browser never fills in its saved CRM login (it used to put the user name into the
 * Page id and the password into the token). Any token can be pasted: "Find my Pages" lists the
 * Pages it can connect, and the server keeps only that Page's own token, long-lived when the
 * Meta app is saved.
 */
function MetaDialog({ onClose, pageId: fixedPage }: { onClose: () => void; pageId?: string }) {
  const t = useTranslations('socialSettings');
  const qc = useQueryClient();
  const toast = useToast();
  const [pageId, setPageId] = useState(fixedPage ?? '');
  const [token, setToken] = useState('');
  const [connected, setConnected] = useState<MetaCheckView | null>(null);
  const body = () => ({ pageId: pageId.replace(/\s/g, ''), accessToken: token });
  const pages = useMutation({
    mutationFn: () =>
      api<SocialMetaPagesView>('/social/setup/meta/pages', {
        method: 'POST',
        body: { accessToken: token },
      }),
    onSuccess: (r) => {
      if (fixedPage) return;
      if (r.pages.length === 1 && r.pages[0]) setPageId(r.pages[0].id);
    },
  });
  const check = useMutation({
    mutationFn: () =>
      api<MetaCheckView>('/social/setup/meta/check', { method: 'POST', body: body() }),
  });
  const connect = useMutation({
    mutationFn: () =>
      api<SocialMetaConnectView>('/social/setup/meta', { method: 'POST', body: body() }),
    onSuccess: ({ accounts, check: report }) => {
      toast(
        accounts.some((r) => r.platform === 'instagram') ? t('pageAndInstagram') : t('pageOnly'),
        'success',
      );
      void qc.invalidateQueries({ queryKey: KEY });
      // Connected, but some features will not work: keep the dialog open on the report.
      if (report.steps.some((st) => st.result === 'warning')) setConnected(report);
      else onClose();
    },
  });
  const found = pages.data;
  return (
    <Dialog
      open
      title={fixedPage ? t('reconnectTitle') : t('connectPage')}
      description={t('connectAnyTokenHelp')}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <form
        className="flex flex-col gap-4"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          connect.mutate();
        }}
      >
        <Field
          label={t('anyToken')}
          hint={t('anyTokenHint')}
          error={fieldError(connect.error, 'accessToken') ?? fieldError(pages.error, 'accessToken')}
        >
          {(p) => (
            <textarea
              {...p}
              required
              rows={3}
              name="meta-access-token"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              dir="ltr"
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                pages.reset();
              }}
              className="w-full rounded-lg border border-line bg-surface p-3 font-mono text-xs break-all"
            />
          )}
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            busy={pages.isPending}
            disabled={!token.trim()}
            onClick={() => {
              pages.mutate();
            }}
          >
            <Search className="size-4" aria-hidden />
            {t('findPages')}
          </Button>
          {found ? (
            <span className="text-xs text-muted">
              {found.kind === 'page'
                ? t('tokenIsPage')
                : found.exchanged
                  ? t('tokenLongLived')
                  : found.appSaved
                    ? t('tokenUserKept')
                    : t('tokenUserNoApp')}
            </span>
          ) : null}
        </div>
        {found && found.pages.length > 1 && !fixedPage ? (
          <Field label={t('choosePage')}>
            {(p) => (
              <Select
                {...p}
                value={pageId}
                onChange={(e) => {
                  setPageId(e.target.value);
                }}
              >
                <option value="">{t('choosePagePlaceholder')}</option>
                {found.pages.map((pg) => (
                  <option key={pg.id} value={pg.id}>
                    {pg.name} ({pg.id})
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        {found && fixedPage && !found.pages.some((pg) => pg.id === fixedPage) ? (
          <p className="text-sm text-warning">{t('tokenNotForPage')}</p>
        ) : null}
        <Field
          label={t('pageId')}
          hint={t('pageIdHint')}
          error={fieldError(connect.error, 'pageId')}
        >
          {(p) => (
            <Input
              {...p}
              required
              name="meta-page-id"
              autoComplete="off"
              data-1p-ignore
              data-lpignore="true"
              inputMode="numeric"
              pattern="[0-9 ]*"
              readOnly={Boolean(fixedPage)}
              dir="ltr"
              value={pageId}
              onChange={(e) => {
                setPageId(e.target.value);
              }}
            />
          )}
        </Field>
        {pages.error && !fieldError(pages.error, 'accessToken') ? (
          <ProblemNote error={pages.error} />
        ) : null}
        {connect.error &&
        !(connect.error instanceof ApiError && connect.error.problem.errors?.length) ? (
          <ProblemNote error={connect.error} />
        ) : null}
        {connected ? (
          <>
            <p role="status" className="text-sm text-warning">
              {t('check.connectedWithWarnings')}
            </p>
            <MetaCheckReport report={connected} />
          </>
        ) : check.data ? (
          <MetaCheckReport report={check.data} />
        ) : null}
        {check.error ? <ProblemNote error={check.error} /> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {connected ? t('check.close') : t('cancel')}
          </Button>
          <Button
            variant="secondary"
            busy={check.isPending}
            disabled={!pageId || !token || Boolean(connected)}
            onClick={() => {
              check.mutate();
            }}
          >
            <ShieldCheck className="size-4" aria-hidden />
            {t('check.run')}
          </Button>
          <Button type="submit" busy={connect.isPending} disabled={Boolean(connected)}>
            {fixedPage ? t('reconnect') : t('connect')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const RESULT_TONE = {
  passed: 'success',
  failed: 'danger',
  warning: 'warning',
  skipped: 'neutral',
} as const;

/** The Page token check, one line per Meta call (never shows the token). */
function MetaCheckReport({ report }: { report: MetaCheckView }) {
  const t = useTranslations('socialSettings.check');
  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-lg border border-line bg-surface2 p-3 text-xs"
    >
      <p className="text-sm font-medium">
        {report.ok ? t('ok') : t('failed')}
        <span className="ms-2 font-normal text-muted" dir="ltr">
          {t('meta', {
            version: report.graphVersion,
            type: report.tokenType ?? t('unknown'),
            expires: report.expiresAt ?? t('unknown'),
          })}
        </span>
      </p>
      <ul className="flex flex-col gap-2">
        {report.steps.map((st) => (
          <li key={st.id} className="flex flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={RESULT_TONE[st.result]}>{t(`result.${st.result}`)}</Badge>
              <span className="font-medium">{t(`step.${st.id}`)}</span>
              <code className="truncate text-muted" dir="ltr">
                {st.request}
              </code>
            </div>
            <p className="text-muted" dir="auto">
              {st.status ? (
                <span dir="ltr">
                  {t('httpCode', {
                    status: st.status,
                    code: st.code ?? '-',
                    subcode: st.subcode ?? '-',
                  })}{' '}
                </span>
              ) : null}
              {st.message}
              {st.fbtraceId ? (
                <span className="ms-1" dir="ltr">
                  {t('trace', { id: st.fbtraceId })}
                </span>
              ) : null}
            </p>
          </li>
        ))}
      </ul>
      {report.missingScopes.length ? (
        <p className="text-warning" dir="ltr">
          {t('missingScopes', { scopes: report.missingScopes.join(', ') })}
        </p>
      ) : null}
    </div>
  );
}

function AppDialog({
  platform,
  clientId: savedId,
  redirectUrl,
  onClose,
}: {
  platform: 'linkedin' | 'x' | 'youtube';
  clientId: string;
  redirectUrl: string;
  onClose: () => void;
}) {
  const t = useTranslations('socialSettings');
  const qc = useQueryClient();
  const toast = useToast();
  const [clientId, setClientId] = useState(savedId);
  const [secret, setSecret] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api('/social/setup/apps', {
        method: 'PUT',
        body: { platform, clientId, ...(secret ? { clientSecret: secret } : {}) },
      }),
    onSuccess: () => {
      toast(t('appSaved'), 'success');
      void qc.invalidateQueries({ queryKey: KEY });
      onClose();
    },
  });
  return (
    <Dialog
      open
      title={t('appTitle', { platform: PLATFORM_LABEL[platform] })}
      description={t(`appHelp.${platform}`)}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{t('redirectUrl')}</span>
          <div className="flex items-center gap-2">
            <code
              className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface2 px-2 py-2 text-xs"
              dir="ltr"
            >
              {redirectUrl}
            </code>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('copy')}
              onClick={() => {
                void navigator.clipboard.writeText(redirectUrl).then(() => {
                  toast(t('copied'), 'success');
                });
              }}
            >
              <Copy className="size-4" aria-hidden />
            </Button>
          </div>
        </div>
        <Field label={t('clientId')} error={fieldError(save.error, 'clientId')}>
          {(p) => (
            <Input
              {...p}
              required
              dir="ltr"
              autoComplete="off"
              value={clientId}
              onChange={(e) => {
                setClientId(e.target.value);
              }}
            />
          )}
        </Field>
        <Field
          label={t('clientSecret')}
          hint={savedId ? t('secretKeep') : undefined}
          error={fieldError(save.error, 'clientSecret')}
        >
          {(p) => (
            <Input
              {...p}
              type="password"
              dir="ltr"
              autoComplete="off"
              required={!savedId}
              value={secret}
              onChange={(e) => {
                setSecret(e.target.value);
              }}
            />
          )}
        </Field>
        {save.error && !(save.error instanceof ApiError && save.error.problem.errors?.length) ? (
          <ProblemNote error={save.error} />
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type="submit" busy={save.isPending}>
            {t('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function AiCard({ ai }: { ai: SocialAiSettingsView }) {
  const t = useTranslations('socialSettings');
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState({
    textProvider: ai.textProvider,
    textModel: ai.textModel,
    imageModel: ai.imageModel,
    imageProvider: ai.imageProvider,
    brandVoice: ai.brandVoice,
    imageStyle: ai.imageStyle,
    language: ai.language,
    hashtags: ai.hashtags,
    prepareHours: ai.prepareHours,
  });
  const [anthropicKey, setAnthropicKey] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');
  const [geminiKey, setGeminiKey] = useState('');
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
  };
  const save = useMutation({
    mutationFn: () =>
      api('/social/setup/ai', {
        method: 'PUT',
        body: {
          ...form,
          ...(anthropicKey ? { anthropicKey } : {}),
          ...(openaiKey ? { openaiKey } : {}),
          ...(geminiKey ? { geminiKey } : {}),
        },
      }),
    onSuccess: () => {
      setAnthropicKey('');
      setOpenaiKey('');
      setGeminiKey('');
      toast(t('aiSaved'), 'success');
      void qc.invalidateQueries({ queryKey: ['social'] });
    },
  });
  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Sparkles className="size-5" aria-hidden />
          {t('aiTitle')}
        </h2>
        <p className="mt-1 text-sm text-muted">{t('aiHelp')}</p>
        <div className="mt-2 flex flex-wrap gap-1">
          <Badge tone={ai.ready.text ? 'success' : 'warning'}>
            {ai.ready.text ? t('textReady') : t('textNotReady')}
          </Badge>
          <Badge tone={ai.imageProvider === 'none' || ai.ready.image ? 'success' : 'warning'}>
            {ai.imageProvider === 'none'
              ? t('imageOwn')
              : ai.ready.image
                ? t('imageReady')
                : t('imageNotReady')}
          </Badge>
        </div>
      </div>
      <form
        className="grid gap-4 md:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t('textProvider')}>
          {(p) => (
            <Select
              {...p}
              value={form.textProvider}
              onChange={(e) => {
                const next = e.target.value as SocialTextProvider;
                set('textProvider', next);
                // Gemini is offered on free-tier models only; other providers take a typed model.
                if (next === 'gemini' && !isGeminiFreeTierModel(form.textModel))
                  set('textModel', GEMINI_DEFAULT_MODEL);
                if (next === 'anthropic' && isGeminiFreeTierModel(form.textModel))
                  set('textModel', SOCIAL_AI_DEFAULTS.textModel);
                if (next === 'openai' && isGeminiFreeTierModel(form.textModel))
                  set('textModel', '');
              }}
            >
              <option value="anthropic">Anthropic (Claude)</option>
              <option value="openai">OpenAI</option>
              <option value="gemini">{t('geminiFree')}</option>
            </Select>
          )}
        </Field>
        {form.textProvider === 'gemini' ? (
          <Field
            label={t('textModel')}
            hint={t('geminiModelHint')}
            error={fieldError(save.error, 'textModel')}
          >
            {(p) => (
              <Select
                {...p}
                dir="ltr"
                value={form.textModel}
                onChange={(e) => {
                  set('textModel', e.target.value);
                }}
              >
                {GEMINI_FREE_TIER_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.id})
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : (
          <Field label={t('textModel')} error={fieldError(save.error, 'textModel')}>
            {(p) => (
              <Input
                {...p}
                dir="ltr"
                value={form.textModel}
                onChange={(e) => {
                  set('textModel', e.target.value);
                }}
              />
            )}
          </Field>
        )}
        <Field label={t('imageProvider')} hint={t('imageProviderHint')}>
          {(p) => (
            <Select
              {...p}
              value={form.imageProvider}
              onChange={(e) => {
                set('imageProvider', e.target.value as 'none' | 'openai');
              }}
            >
              <option value="none">{t('imageSource.none')}</option>
              <option value="openai">{t('imageSource.openai')}</option>
            </Select>
          )}
        </Field>
        {form.imageProvider === 'openai' ? (
          <Field
            label={t('imageModel')}
            hint={t('imageModelHint')}
            error={fieldError(save.error, 'imageModel')}
          >
            {(p) => (
              <Input
                {...p}
                dir="ltr"
                value={form.imageModel}
                onChange={(e) => {
                  set('imageModel', e.target.value);
                }}
              />
            )}
          </Field>
        ) : null}
        <Field label={t('language')}>
          {(p) => (
            <Select
              {...p}
              value={form.language}
              onChange={(e) => {
                set('language', e.target.value as 'en' | 'ar' | 'both');
              }}
            >
              <option value="en">{t('lang.en')}</option>
              <option value="ar">{t('lang.ar')}</option>
              <option value="both">{t('lang.both')}</option>
            </Select>
          )}
        </Field>
        <Field
          label={t('anthropicKey')}
          hint={ai.hasAnthropicKey ? t('keySaved') : t('keyMissing')}
          error={fieldError(save.error, 'anthropicKey')}
        >
          {(p) => (
            <Input
              {...p}
              type="password"
              dir="ltr"
              autoComplete="off"
              value={anthropicKey}
              onChange={(e) => {
                setAnthropicKey(e.target.value);
              }}
            />
          )}
        </Field>
        <Field
          label={t('openaiKey')}
          hint={ai.hasOpenaiKey ? t('keySaved') : t('keyMissing')}
          error={fieldError(save.error, 'openaiKey')}
        >
          {(p) => (
            <Input
              {...p}
              type="password"
              dir="ltr"
              autoComplete="off"
              value={openaiKey}
              onChange={(e) => {
                setOpenaiKey(e.target.value);
              }}
            />
          )}
        </Field>
        <Field
          label={t('geminiKey')}
          hint={`${ai.hasGeminiKey ? t('keySaved') : t('keyMissing')} ${t('geminiKeyHint')}`}
          error={fieldError(save.error, 'geminiKey')}
        >
          {(p) => (
            <Input
              {...p}
              type="password"
              dir="ltr"
              autoComplete="off"
              value={geminiKey}
              onChange={(e) => {
                setGeminiKey(e.target.value);
              }}
            />
          )}
        </Field>
        <div className="md:col-span-2">
          <Field label={t('brandVoice')} hint={t('brandVoiceHint')}>
            {(p) => (
              <textarea
                {...p}
                rows={4}
                maxLength={3000}
                dir="auto"
                value={form.brandVoice}
                onChange={(e) => {
                  set('brandVoice', e.target.value);
                }}
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none"
              />
            )}
          </Field>
        </div>
        {form.imageProvider === 'openai' ? (
          <Field label={t('imageStyle')} hint={t('imageStyleHint')}>
            {(p) => (
              <Input
                {...p}
                maxLength={1000}
                dir="auto"
                value={form.imageStyle}
                onChange={(e) => {
                  set('imageStyle', e.target.value);
                }}
              />
            )}
          </Field>
        ) : null}
        <Field label={t('hashtags')}>
          {(p) => (
            <Input
              {...p}
              maxLength={500}
              dir="auto"
              value={form.hashtags}
              onChange={(e) => {
                set('hashtags', e.target.value);
              }}
            />
          )}
        </Field>
        <Field
          label={t('prepareHours')}
          hint={t('prepareHoursHint')}
          error={fieldError(save.error, 'prepareHours')}
        >
          {(p) => (
            <Input
              {...p}
              type="number"
              min={1}
              max={336}
              value={form.prepareHours}
              onChange={(e) => {
                set('prepareHours', Number(e.target.value));
              }}
            />
          )}
        </Field>
        {save.error && !(save.error instanceof ApiError && save.error.problem.errors?.length) ? (
          <div className="md:col-span-2">
            <ProblemNote error={save.error} />
          </div>
        ) : null}
        <div className="flex justify-end md:col-span-2">
          <Button type="submit" busy={save.isPending}>
            {t('save')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
