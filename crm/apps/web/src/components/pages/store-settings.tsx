'use client';

import {
  type CryptoNetwork,
  type IbSettings,
  NETWORK_LABELS,
  type WalletView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type ReactNode, type SyntheticEvent, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { Switch } from '../ui/switch';
import { textareaClass } from './store-products';
import { StoreTabs } from './store-tabs';

const NETWORKS: CryptoNetwork[] = ['TRC20', 'BEP20', 'ERC20'];

interface AgentView {
  id: string;
  name: string;
  lastSeenAt: string | null;
  createdAt: string;
  revoked: boolean;
}
interface ScreenView {
  login: string;
  server: string;
  passwordKind: 'master' | 'investor';
  symbol: string;
  slot: number | null;
  status: string | null;
  seenAt: string | null;
  online: boolean;
}
interface FeedView {
  id: string;
  name: string;
  /** The EA running on this account, shown to clients. */
  eaName: string | null;
  enabled: boolean;
  sortOrder: number;
  updatedAt: string | null;
  online: boolean;
  /** The MT5 account behind the live screen; only sent to the Founder. */
  mt5: ScreenView | null;
}

/** The Founder's remote view of one MT5 screen (noVNC behind the web server's Founder check). */
const screenAdminUrl = (slot: number) =>
  `/mt5-screen/${String(slot)}/vnc.html?path=mt5-screen/${String(slot)}/websockify&autoconnect=1&resize=scale&reconnect=1`;

/** Renames a feed and sets which EA runs on its account (both shown to clients). */
function FeedEditDialog({ feed, onClose }: { feed: FeedView | null; onClose: () => void }) {
  const t = useTranslations('storeSettings');
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [eaName, setEaName] = useState('');
  const [openFor, setOpenFor] = useState<string | null>(null);
  if (feed && openFor !== feed.id) {
    setOpenFor(feed.id);
    setName(feed.name);
    setEaName(feed.eaName ?? '');
  }
  const save = useMutation({
    mutationFn: () =>
      api(`/store/live-feeds/${feed?.id ?? ''}`, {
        method: 'PATCH',
        body: { name: name.trim(), eaName: eaName.trim() || null },
      }),
    onSuccess: () => {
      setOpenFor(null);
      void qc.invalidateQueries({ queryKey: ['store', 'feeds'] });
      onClose();
    },
  });
  return (
    <Dialog
      open={feed !== null}
      onOpenChange={(o) => {
        if (!o) {
          setOpenFor(null);
          onClose();
        }
      }}
      title={t('editFeed')}
      description={t('editFeedHelp')}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t('feedName')}>
          {(p) => (
            <Input
              {...p}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
              minLength={2}
              maxLength={60}
              required
            />
          )}
        </Field>
        <Field label={t('eaName')} hint={t('eaNameHint')}>
          {(p) => (
            <Input
              {...p}
              value={eaName}
              onChange={(e) => {
                setEaName(e.target.value);
              }}
              maxLength={80}
            />
          )}
        </Field>
        <ProblemNote error={save.error} />
        <Button type="submit" busy={save.isPending} disabled={name.trim().length < 2}>
          {t('saveFeed')}
        </Button>
      </form>
    </Dialog>
  );
}

/** Sets or replaces the MT5 account a live screen runs (Founder only). */
function Mt5Dialog({ feed, onClose }: { feed: FeedView | null; onClose: () => void }) {
  const t = useTranslations('storeSettings');
  const qc = useQueryClient();
  const [login, setLogin] = useState('');
  const [server, setServer] = useState('');
  const [password, setPassword] = useState('');
  const [kind, setKind] = useState<'master' | 'investor'>('investor');
  const [symbol, setSymbol] = useState('XAUUSD');
  const [openFor, setOpenFor] = useState<string | null>(null);
  if (feed && openFor !== feed.id) {
    setOpenFor(feed.id);
    setLogin(feed.mt5?.login ?? '');
    setServer(feed.mt5?.server ?? '');
    setPassword('');
    setKind(feed.mt5?.passwordKind ?? 'investor');
    setSymbol(feed.mt5?.symbol ?? 'XAUUSD');
  }
  const save = useMutation({
    mutationFn: () =>
      api(`/store/live-feeds/${feed?.id ?? ''}/mt5`, {
        method: 'PUT',
        body: {
          login: login.trim(),
          server: server.trim(),
          passwordKind: kind,
          symbol: symbol.trim() || 'XAUUSD',
          ...(password ? { password } : {}),
        },
      }),
    onSuccess: () => {
      setPassword('');
      setOpenFor(null);
      void qc.invalidateQueries({ queryKey: ['store', 'feeds'] });
      onClose();
    },
  });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Dialog
      open={feed !== null}
      onOpenChange={(o) => {
        if (!o) {
          setOpenFor(null);
          onClose();
        }
      }}
      title={t('mt5Title', { name: feed?.name ?? '' })}
      description={t('mt5Help')}
    >
      <form className="flex flex-col gap-3" onSubmit={submit} autoComplete="off">
        <Field label={t('mt5Login')}>
          {(p) => (
            <Input
              {...p}
              inputMode="numeric"
              value={login}
              onChange={(e) => {
                setLogin(e.target.value);
              }}
              required
            />
          )}
        </Field>
        <Field label={t('mt5Server')} hint={t('mt5ServerHint')}>
          {(p) => (
            <Input
              {...p}
              value={server}
              onChange={(e) => {
                setServer(e.target.value);
              }}
              required
            />
          )}
        </Field>
        <Field label={t('mt5Kind')}>
          {(p) => (
            <Select
              {...p}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value === 'master' ? 'master' : 'investor');
              }}
            >
              <option value="investor">{t('mt5Investor')}</option>
              <option value="master">{t('mt5Master')}</option>
            </Select>
          )}
        </Field>
        <Field label={t('mt5Password')} hint={feed?.mt5 ? t('mt5PasswordKeep') : undefined}>
          {(p) => (
            <Input
              {...p}
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
              required={!feed?.mt5}
            />
          )}
        </Field>
        <Field label={t('mt5Symbol')} hint={t('mt5SymbolHint')}>
          {(p) => (
            <Input
              {...p}
              value={symbol}
              onChange={(e) => {
                setSymbol(e.target.value);
              }}
            />
          )}
        </Field>
        <ProblemNote error={save.error} />
        <Button type="submit" busy={save.isPending}>
          {feed?.mt5 ? t('mt5Replace') : t('mt5Save')}
        </Button>
      </form>
    </Dialog>
  );
}

function Section({
  title,
  help,
  action,
  children,
}: {
  title: string;
  help: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{title}</h2>
          <p className="max-w-2xl text-sm text-muted">{help}</p>
        </div>
        {action}
      </div>
      {children}
    </Card>
  );
}

/** A secret shown once, right after it is made. */
function TokenDialog({ token, onClose }: { token: string | null; onClose: () => void }) {
  const t = useTranslations('storeSettings');
  const tc = useTranslations('common');
  const notify = useToast();
  return (
    <Dialog
      open={token !== null}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('tokenTitle')}
      description={t('tokenHelp')}
    >
      <div className="flex flex-col gap-3">
        <code className="rounded-lg bg-surface2 p-3 text-sm break-all" dir="ltr">
          {token}
        </code>
        <Button
          variant="secondary"
          onClick={() => {
            if (token)
              void navigator.clipboard.writeText(token).then(() => {
                notify(tc('copied'));
              });
          }}
        >
          <Copy className="size-4" aria-hidden />
          {tc('copy')}
        </Button>
      </div>
    </Dialog>
  );
}

function WalletForm({ wallet, onDone }: { wallet?: WalletView; onDone: () => void }) {
  const t = useTranslations('storeSettings');
  const [f, setF] = useState({
    network: wallet?.network ?? 'TRC20',
    address: wallet?.address ?? '',
    label: wallet?.label ?? '',
    enabled: wallet?.enabled ?? true,
    sortOrder: String(wallet?.sortOrder ?? 0),
  });
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, sortOrder: Number(f.sortOrder) || 0 };
      return wallet
        ? api(`/store/wallets/${wallet.id}`, { method: 'PUT', body })
        : api('/store/wallets', { body });
    },
    onSuccess: onDone,
  });
  const errors: Record<string, string> =
    save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <Field label={t('network')} error={errors.network}>
        {(p) => (
          <Select
            {...p}
            value={f.network}
            onChange={(e) => {
              setF((x) => ({ ...x, network: e.target.value as CryptoNetwork }));
            }}
          >
            {NETWORKS.map((n) => (
              <option key={n} value={n}>
                {NETWORK_LABELS[n]}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label={t('address')} hint={t('addressHint')} error={errors.address}>
        {(p) => (
          <Input
            {...p}
            value={f.address}
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setF((x) => ({ ...x, address: e.target.value }));
            }}
          />
        )}
      </Field>
      <Field label={t('walletLabel')} error={errors.label}>
        {(p) => (
          <Input
            {...p}
            value={f.label}
            onChange={(e) => {
              setF((x) => ({ ...x, label: e.target.value }));
            }}
          />
        )}
      </Field>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm">{t('walletOn')}</span>
        <Switch
          label={t('walletOn')}
          checked={f.enabled}
          onCheckedChange={(v) => {
            setF((x) => ({ ...x, enabled: v }));
          }}
        />
      </div>
      {Object.keys(errors).length ? null : <ProblemNote error={save.error} />}
      <Button type="submit" busy={save.isPending}>
        {t('saveWallet')}
      </Button>
    </form>
  );
}

function Wallets({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations('storeSettings');
  const qc = useQueryClient();
  const [editing, setEditing] = useState<WalletView | 'new' | null>(null);
  const wallets = useQuery({
    queryKey: ['store', 'wallets'],
    queryFn: () => api<WalletView[]>('/store/wallets'),
  });
  return (
    <Section
      title={t('wallets')}
      help={t('walletsHelp')}
      action={
        canEdit ? (
          <Button
            size="sm"
            onClick={() => {
              setEditing('new');
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('addWallet')}
          </Button>
        ) : null
      }
    >
      <QueryState
        query={wallets}
        empty={
          wallets.data?.length === 0 ? (
            <p className="text-sm text-muted">{t('noWallets')}</p>
          ) : undefined
        }
      >
        <ul className="flex flex-col divide-y divide-line">
          {wallets.data?.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center gap-2 py-2">
              <Badge tone={w.enabled ? 'success' : 'neutral'}>{NETWORK_LABELS[w.network]}</Badge>
              <span className="min-w-0 flex-1 text-sm break-all" dir="ltr">
                {w.address}
              </span>
              {w.label ? <span className="text-sm text-muted">{w.label}</span> : null}
              {!w.enabled ? <span className="text-xs text-muted">{t('off')}</span> : null}
              {canEdit ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditing(w);
                  }}
                >
                  {t('edit')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </QueryState>
      <Dialog
        open={editing !== null}
        onOpenChange={(o) => {
          if (!o) setEditing(null);
        }}
        title={editing === 'new' ? t('addWallet') : t('editWallet')}
        description={t('walletWarning')}
      >
        {editing !== null ? (
          <WalletForm
            key={editing === 'new' ? 'new' : editing.id}
            wallet={editing === 'new' ? undefined : editing}
            onDone={() => {
              setEditing(null);
              void qc.invalidateQueries({ queryKey: ['store', 'wallets'] });
            }}
          />
        ) : null}
      </Dialog>
    </Section>
  );
}

function IbForm({ ib, canEdit }: { ib: IbSettings; canEdit: boolean }) {
  const t = useTranslations('storeSettings');
  const notify = useToast();
  const qc = useQueryClient();
  const [brokers, setBrokers] = useState(ib.brokers.map((b) => ({ ...b })));
  const [note, setNote] = useState(ib.note ?? '');
  const save = useMutation({
    mutationFn: () =>
      api('/store/ib', {
        method: 'PUT',
        body: {
          brokers: brokers.map((b) => ({ broker: b.broker, link: b.link.trim() })),
          note,
        },
      }),
    onSuccess: () => {
      notify(t('ibSaved'));
      void qc.invalidateQueries({ queryKey: ['store', 'ib'] });
    },
  });
  const errors: Record<string, string> =
    save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const edit = (i: number, k: 'broker' | 'link', v: string) => {
    setBrokers((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  };
  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {brokers.length === 0 ? <p className="text-sm text-muted">{t('noBrokers')}</p> : null}
      {brokers.map((b, i) => (
        <div
          key={i}
          className="flex flex-col gap-3 rounded-lg border border-line p-3 sm:flex-row sm:items-start"
        >
          <div className="sm:w-48">
            <Field label={t('ibBroker')} error={errors[`brokers.${String(i)}.broker`]}>
              {(p) => (
                <Input
                  {...p}
                  disabled={!canEdit}
                  value={b.broker}
                  onChange={(e) => {
                    edit(i, 'broker', e.target.value);
                  }}
                />
              )}
            </Field>
          </div>
          <div className="min-w-0 flex-1">
            <Field label={t('ibLink')} error={errors[`brokers.${String(i)}.link`]}>
              {(p) => (
                <Input
                  {...p}
                  type="url"
                  dir="ltr"
                  disabled={!canEdit}
                  value={b.link}
                  placeholder="https://"
                  onChange={(e) => {
                    edit(i, 'link', e.target.value);
                  }}
                />
              )}
            </Field>
          </div>
          {canEdit ? (
            <button
              type="button"
              className="self-end rounded p-2 text-muted hover:text-danger sm:mt-6 sm:self-start"
              aria-label={t('removeBroker', { broker: b.broker || '—' })}
              onClick={() => {
                setBrokers((xs) => xs.filter((_, j) => j !== i));
              }}
            >
              <Trash2 className="size-4" aria-hidden />
            </button>
          ) : null}
        </div>
      ))}
      {canEdit && brokers.length < 6 ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={() => {
            setBrokers((xs) => [...xs, { broker: '', link: '' }]);
          }}
        >
          <Plus className="size-4" aria-hidden />
          {t('addBroker')}
        </Button>
      ) : null}
      <Field label={t('ibNote')} hint={t('ibNoteHint')} error={errors.note}>
        {(p) => (
          <textarea
            {...p}
            className={textareaClass}
            disabled={!canEdit}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
            }}
          />
        )}
      </Field>
      {Object.keys(errors).length ? null : <ProblemNote error={save.error} />}
      {canEdit ? (
        <Button type="submit" busy={save.isPending} className="self-start">
          {t('saveIb')}
        </Button>
      ) : null}
    </form>
  );
}

function Ib({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations('storeSettings');
  const ib = useQuery({ queryKey: ['store', 'ib'], queryFn: () => api<IbSettings>('/store/ib') });
  return (
    <Section title={t('ib')} help={t('ibHelp')}>
      <QueryState query={ib}>
        {ib.data ? <IbForm ib={ib.data} canEdit={canEdit} /> : null}
      </QueryState>
    </Section>
  );
}

function NameForm({
  label,
  onSubmit,
  busy,
  error,
}: {
  label: string;
  onSubmit: (name: string) => void;
  busy: boolean;
  error: unknown;
}) {
  const t = useTranslations('storeSettings');
  const [name, setName] = useState('');
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(name);
      }}
    >
      <Field label={label}>
        {(p) => (
          <Input
            {...p}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        )}
      </Field>
      <ProblemNote error={error} />
      <Button type="submit" busy={busy} disabled={name.trim().length < 2}>
        {t('create')}
      </Button>
    </form>
  );
}

function Feeds() {
  const t = useTranslations('storeSettings');
  const tl = useTranslations('live');
  const { relative } = useDates();
  const qc = useQueryClient();
  const founder = useMe().level === 0;
  const [adding, setAdding] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [mt5For, setMt5For] = useState<FeedView | null>(null);
  const [editFor, setEditFor] = useState<FeedView | null>(null);
  const clearMt5 = useMutation({
    mutationFn: (id: string) => api(`/store/live-feeds/${id}/mt5`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['store', 'feeds'] }),
  });
  const feeds = useQuery({
    queryKey: ['store', 'feeds'],
    queryFn: () => api<FeedView[]>('/store/live-feeds'),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['store', 'feeds'] });
  const create = useMutation({
    mutationFn: (name: string) =>
      api<{ id: string; token: string }>('/store/live-feeds', { body: { name } }),
    onSuccess: (r) => {
      setAdding(false);
      setToken(r.token);
      void refresh();
    },
  });
  const patch = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api(`/store/live-feeds/${id}`, { method: 'PATCH', body: { enabled } }),
    onSuccess: () => void refresh(),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/store/live-feeds/${id}`, { method: 'DELETE' }),
    onSuccess: () => void refresh(),
  });
  return (
    <Section
      title={t('feeds')}
      help={t('feedsHelp')}
      action={
        <Button
          size="sm"
          onClick={() => {
            setAdding(true);
          }}
        >
          <Plus className="size-4" aria-hidden />
          {t('addFeed')}
        </Button>
      }
    >
      <QueryState
        query={feeds}
        empty={
          feeds.data?.length === 0 ? (
            <p className="text-sm text-muted">{t('noFeeds')}</p>
          ) : undefined
        }
      >
        <ul className="flex flex-col divide-y divide-line">
          {feeds.data?.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="font-medium">{f.name}</span>
              <span className="text-sm text-muted">
                {f.eaName ? t('eaRunning', { ea: f.eaName }) : t('eaNone')}
              </span>
              <button
                className="text-sm text-link hover:underline"
                onClick={() => {
                  setEditFor(f);
                }}
              >
                {t('editFeed')}
              </button>
              <Badge tone={f.online ? 'success' : 'neutral'}>
                {f.online ? tl('live') : tl('offline')}
              </Badge>
              {f.updatedAt ? (
                <span className="text-xs text-muted">
                  {tl('updated', { when: relative(f.updatedAt) })}
                </span>
              ) : null}
              <span className="ms-auto flex items-center gap-2">
                <Switch
                  label={t('showToClients', { name: f.name })}
                  checked={f.enabled}
                  disabled={patch.isPending}
                  onCheckedChange={(enabled) => {
                    patch.mutate({ id: f.id, enabled });
                  }}
                />
                <button
                  className="rounded p-1 text-muted hover:text-danger"
                  aria-label={t('removeFeed', { name: f.name })}
                  onClick={() => {
                    if (window.confirm(t('removeFeedConfirm', { name: f.name })))
                      remove.mutate(f.id);
                  }}
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </span>
              {founder ? (
                <div className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-line bg-surface2 px-3 py-2 text-sm">
                  <span className="font-medium">{t('mt5Screen')}</span>
                  {f.mt5 ? (
                    <>
                      <Badge
                        tone={
                          f.mt5.online ? 'success' : f.mt5.status === 'error' ? 'danger' : 'neutral'
                        }
                      >
                        {f.mt5.online
                          ? tl('live')
                          : f.mt5.status === 'error'
                            ? t('mt5Error')
                            : t('mt5Starting')}
                      </Badge>
                      <span className="text-muted" dir="ltr">
                        {f.mt5.login} · {f.mt5.server} · {f.mt5.symbol} M1
                      </span>
                      <span className="text-xs text-muted">
                        {f.mt5.passwordKind === 'master' ? t('mt5Master') : t('mt5Investor')}
                      </span>
                      <span className="ms-auto flex flex-wrap gap-2">
                        {f.mt5.slot ? (
                          <a
                            href={screenAdminUrl(f.mt5.slot)}
                            target="_blank"
                            rel="noopener"
                            className="text-link hover:underline"
                          >
                            {t('mt5Open')}
                          </a>
                        ) : null}
                        <button
                          className="text-link hover:underline"
                          onClick={() => {
                            setMt5For(f);
                          }}
                        >
                          {t('mt5Change')}
                        </button>
                        <button
                          className="text-danger hover:underline"
                          disabled={clearMt5.isPending}
                          onClick={() => {
                            if (window.confirm(t('mt5RemoveConfirm', { name: f.name })))
                              clearMt5.mutate(f.id);
                          }}
                        >
                          {t('mt5Remove')}
                        </button>
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="text-muted">{t('mt5None')}</span>
                      <button
                        className="ms-auto text-link hover:underline"
                        onClick={() => {
                          setMt5For(f);
                        }}
                      >
                        {t('mt5Add')}
                      </button>
                    </>
                  )}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </QueryState>
      <ProblemNote error={patch.error ?? remove.error ?? clearMt5.error} />
      <FeedEditDialog
        feed={editFor}
        onClose={() => {
          setEditFor(null);
        }}
      />
      <Mt5Dialog
        feed={mt5For}
        onClose={() => {
          setMt5For(null);
        }}
      />
      <Dialog
        open={adding}
        onOpenChange={setAdding}
        title={t('addFeed')}
        description={t('addFeedHelp')}
      >
        <NameForm
          label={t('feedName')}
          busy={create.isPending}
          error={create.error}
          onSubmit={(n) => {
            create.mutate(n);
          }}
        />
      </Dialog>
      <TokenDialog
        token={token}
        onClose={() => {
          setToken(null);
        }}
      />
    </Section>
  );
}

function Agents() {
  const t = useTranslations('storeSettings');
  const { relative } = useDates();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const agents = useQuery({
    queryKey: ['store', 'agents'],
    queryFn: () => api<AgentView[]>('/store/agents'),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['store', 'agents'] });
  const create = useMutation({
    mutationFn: (name: string) =>
      api<{ id: string; token: string }>('/store/agents', { body: { name } }),
    onSuccess: (r) => {
      setAdding(false);
      setToken(r.token);
      void refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/store/agents/${id}/revoke`, { method: 'POST' }),
    onSuccess: () => void refresh(),
  });
  return (
    <Section
      title={t('agents')}
      help={t('agentsHelp')}
      action={
        <Button
          size="sm"
          onClick={() => {
            setAdding(true);
          }}
        >
          <Plus className="size-4" aria-hidden />
          {t('addAgent')}
        </Button>
      }
    >
      <QueryState
        query={agents}
        empty={
          agents.data?.length === 0 ? (
            <p className="text-sm text-muted">{t('noAgents')}</p>
          ) : undefined
        }
      >
        <ul className="flex flex-col divide-y divide-line">
          {agents.data?.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="font-medium">{a.name}</span>
              {a.revoked ? (
                <Badge tone="danger">{t('revoked')}</Badge>
              ) : (
                <span className="text-xs text-muted">
                  {a.lastSeenAt ? t('lastSeen', { when: relative(a.lastSeenAt) }) : t('neverSeen')}
                </span>
              )}
              {!a.revoked ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ms-auto text-danger"
                  busy={revoke.isPending && revoke.variables === a.id}
                  onClick={() => {
                    if (window.confirm(t('revokeAgentConfirm', { name: a.name })))
                      revoke.mutate(a.id);
                  }}
                >
                  {t('revokeAgent')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </QueryState>
      <ProblemNote error={revoke.error} />
      <Dialog
        open={adding}
        onOpenChange={setAdding}
        title={t('addAgent')}
        description={t('addAgentHelp')}
      >
        <NameForm
          label={t('agentName')}
          busy={create.isPending}
          error={create.error}
          onSubmit={(n) => {
            create.mutate(n);
          }}
        />
      </Dialog>
      <TokenDialog
        token={token}
        onClose={() => {
          setToken(null);
        }}
      />
    </Section>
  );
}

/** Payment wallets, the IB link, the live-trading feeds and the MT5 server agents. */
export function StoreSettingsPage() {
  const t = useTranslations('storeSettings');
  const me = useMe();
  const manage = me.can('product.manage');
  return (
    <Page title={t('title')} permission={['product.manage', 'payment.read', 'integration.manage']}>
      <StoreTabs />
      {me.can('payment.read') ? <Wallets canEdit={manage} /> : null}
      {me.can('product.read') ? <Ib canEdit={manage} /> : null}
      {manage ? <Feeds /> : null}
      {me.can('integration.manage') ? <Agents /> : null}
    </Page>
  );
}
