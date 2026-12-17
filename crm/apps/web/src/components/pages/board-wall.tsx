'use client';

import type { ClientBoard, ClientCard, ClientFieldView, ClientStatusView } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { Maximize, Minimize, Play, Pause, Settings2, Trophy, UserRound, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { LABEL_SWATCH } from '../inbox/labels';
import { initials } from '../inbox/hooks';
import { useMoney } from '../pipeline/pipeline';
import { Logo } from '../logo';
import { MeContext } from '@/lib/me';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

const NO_STATUS = 'none';
/** This screen's own choices; a wall screen is one device, so they stay on it. */
const PREFS_KEY = 'fd.boardWall.v1';
const REFRESH_MS = 30_000;
const ROTATE_MS = 20_000;

interface WallPrefs {
  /** Client detail ids to show; null means the details marked "on the card". */
  fields: string[] | null;
  showClosed: boolean;
  rotate: boolean;
}

const DEFAULT_PREFS: WallPrefs = { fields: null, showClosed: true, rotate: false };

function readPrefs(): WallPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const v = JSON.parse(raw) as Partial<WallPrefs>;
    return {
      fields: Array.isArray(v.fields) ? v.fields.filter((x) => typeof x === 'string') : null,
      showClosed: typeof v.showClosed === 'boolean' ? v.showClosed : true,
      rotate: v.rotate === true,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

/**
 * The client board as a wall screen: the same clients the viewer may see on /board, as large cards
 * readable from across the room, with big status filters on top. It refreshes on its own, can go
 * full screen and can step through the statuses by itself.
 */
export function BoardWallPage() {
  const t = useTranslations('boardWall');
  const tc = useTranslations('common');
  const ti = useTranslations('inbox');
  const me = useContext(MeContext);
  const dates = useDates();
  const allowed = (me?.permissions ?? []).includes('conversation.read');
  const [prefs, setPrefs] = useState<WallPrefs>(DEFAULT_PREFS);
  const [status, setStatus] = useState('');
  const [settings, setSettings] = useState(false);
  const [full, setFull] = useState(false);

  useEffect(() => {
    setPrefs(readPrefs());
  }, []);
  const savePrefs = (next: WallPrefs) => {
    setPrefs(next);
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // Private mode: the choice lasts until the page is closed.
    }
  };

  useEffect(() => {
    const on = () => {
      setFull(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', on);
    return () => {
      document.removeEventListener('fullscreenchange', on);
    };
  }, []);
  const toggleFull = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen().catch(() => undefined);
  }, []);

  const board = useQuery({
    queryKey: ['inbox', 'board', { search: '', showClosed: prefs.showClosed }],
    queryFn: () =>
      api<ClientBoard>(
        `/inbox/client-board?${new URLSearchParams({ closed: String(prefs.showClosed) }).toString()}`,
      ),
    enabled: allowed,
    refetchInterval: REFRESH_MS,
    refetchIntervalInBackground: true,
    placeholderData: (prev) => prev,
  });

  const groups = useMemo(() => {
    const statuses = board.data?.statuses ?? [];
    const out: { key: string; status: ClientStatusView | null; cards: ClientCard[] }[] = [
      ...statuses.map((s) => ({ key: s.id, status: s, cards: [] as ClientCard[] })),
      { key: NO_STATUS, status: null, cards: [] },
    ];
    const at = new Map(out.map((g) => [g.key, g]));
    for (const c of board.data?.cards ?? []) at.get(c.status?.id ?? NO_STATUS)?.cards.push(c);
    return out.filter(
      (g) => g.cards.length || (g.status && (prefs.showClosed || !g.status.closed)),
    );
  }, [board.data, prefs.showClosed]);

  // Stepping through the statuses that have clients, for a screen nobody touches.
  const withClients = useMemo(
    () => groups.filter((g) => g.cards.length).map((g) => g.key),
    [groups],
  );
  useEffect(() => {
    if (!prefs.rotate || withClients.length === 0) return;
    const h = setInterval(() => {
      setStatus((cur) => {
        const i = withClients.indexOf(cur);
        return withClients[(i + 1) % withClients.length] ?? '';
      });
    }, ROTATE_MS);
    return () => {
      clearInterval(h);
    };
  }, [prefs.rotate, withClients]);

  const fields: ClientFieldView[] = useMemo(() => {
    const all = board.data?.fields ?? [];
    return prefs.fields === null
      ? all.filter((f) => f.onCard)
      : all.filter((f) => prefs.fields?.includes(f.id));
  }, [board.data, prefs.fields]);

  const cards = useMemo(() => {
    const list = status
      ? (groups.find((g) => g.key === status)?.cards ?? [])
      : groups.flatMap((g) => g.cards);
    return list;
  }, [groups, status]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-bg text-text">
      <header className="flex items-center gap-2 border-b border-line bg-surface px-4 py-3 md:gap-4 md:px-6 md:py-4">
        <Logo className="w-10 md:w-12" />
        <h1 className="truncate text-xl font-semibold md:text-3xl">{t('title')}</h1>
        <span aria-hidden className="flex-1" />
        <span className="hidden text-lg text-muted tabular-nums lg:inline">
          {board.dataUpdatedAt
            ? t('updated', { when: dates.time(new Date(board.dataUpdatedAt).toISOString()) })
            : null}
        </span>
        <WallButton
          label={prefs.rotate ? t('stopRotate') : t('rotate')}
          onClick={() => {
            savePrefs({ ...prefs, rotate: !prefs.rotate });
          }}
          pressed={prefs.rotate}
        >
          {prefs.rotate ? (
            <Pause className="size-6" aria-hidden />
          ) : (
            <Play className="size-6" aria-hidden />
          )}
        </WallButton>
        <WallButton
          label={t('settings')}
          onClick={() => {
            setSettings(true);
          }}
        >
          <Settings2 className="size-6" aria-hidden />
        </WallButton>
        <WallButton label={full ? t('exitFullScreen') : t('fullScreen')} onClick={toggleFull}>
          {full ? (
            <Minimize className="size-6" aria-hidden />
          ) : (
            <Maximize className="size-6" aria-hidden />
          )}
        </WallButton>
        <Link
          href="/board"
          aria-label={t('close')}
          title={t('close')}
          className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-line hover:bg-surface2 md:size-12"
        >
          <X className="size-6" aria-hidden />
        </Link>
      </header>

      {!allowed ? (
        <p className="p-8 text-xl text-muted">{tc('notAllowed')}</p>
      ) : board.isPending ? (
        <div className="p-8">
          <Spinner label={t('loading')} />
        </div>
      ) : board.error ? (
        <div className="p-8">
          <ProblemNote error={board.error} />
        </div>
      ) : (
        <>
          <div
            role="group"
            aria-label={t('filterByStatus')}
            className="flex gap-3 overflow-x-auto border-b border-line px-4 py-3 md:flex-wrap md:px-6 md:py-4"
          >
            <StatusTab
              label={t('all')}
              count={board.data.cards.length}
              active={!status}
              onClick={() => {
                setStatus('');
              }}
            />
            {groups.map((g) => (
              <StatusTab
                key={g.key}
                label={g.status?.name ?? ti('noStatus')}
                color={g.status ? LABEL_SWATCH[g.status.color] : LABEL_SWATCH.gray}
                count={g.cards.length}
                active={status === g.key}
                onClick={() => {
                  setStatus(status === g.key ? '' : g.key);
                }}
              />
            ))}
          </div>
          <main className="flex-1 overflow-y-auto p-4 md:p-6">
            {board.data.truncated ? (
              <p className="mb-4 text-lg text-warning">{t('truncated')}</p>
            ) : null}
            {cards.length === 0 ? (
              <p className="py-16 text-center text-2xl text-muted">
                {status ? t('noneInStatus') : t('empty')}
              </p>
            ) : (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,24rem),1fr))] gap-5">
                {cards.map((c) => (
                  <li key={c.contactId}>
                    <WallCard card={c} fields={fields} />
                  </li>
                ))}
              </ul>
            )}
          </main>
        </>
      )}

      {settings && board.data ? (
        <WallSettings
          fields={board.data.fields}
          prefs={prefs}
          onSave={savePrefs}
          onClose={() => {
            setSettings(false);
          }}
        />
      ) : null}
    </div>
  );
}

function WallButton({
  label,
  onClick,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      {...(pressed === undefined ? {} : { 'aria-pressed': pressed })}
      className={cn(
        'flex size-10 shrink-0 items-center justify-center rounded-xl border border-line hover:bg-surface2 md:size-12',
        pressed && 'border-primary bg-surface2 text-primary',
      )}
    >
      {children}
    </button>
  );
}

function StatusTab({
  label,
  count,
  color,
  active,
  onClick,
}: {
  label: string;
  count: number;
  color?: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex shrink-0 items-center gap-3 rounded-full border-2 px-4 py-2 text-lg md:px-5 md:py-2.5 md:text-xl',
        active
          ? 'border-text bg-surface2 font-semibold'
          : 'border-line bg-surface hover:bg-surface2',
      )}
    >
      {color ? (
        <span aria-hidden className="size-4 rounded-full" style={{ backgroundColor: color }} />
      ) : null}
      <span dir="auto">{label}</span>
      <span className="rounded-full bg-bg px-2.5 text-lg font-semibold tabular-nums">{count}</span>
    </button>
  );
}

/** One client, sized to be read from across the room. */
function WallCard({ card, fields }: { card: ClientCard; fields: ClientFieldView[] }) {
  const t = useTranslations('boardWall');
  const ti = useTranslations('inbox');
  const money = useMoney();
  const color = card.status ? LABEL_SWATCH[card.status.color] : LABEL_SWATCH.gray;
  const deal = card.deal;
  const hasValue = deal?.valueMinor !== null && deal?.valueMinor !== undefined;
  const holder =
    card.consultant?.name ?? (card.heldByManagement ? ti('management') : ti('unassigned'));
  return (
    <article
      className="flex h-full flex-col overflow-hidden rounded-3xl border border-line bg-surface shadow-sm"
      style={{ borderTop: `0.625rem solid ${color}` }}
    >
      <div className="flex items-start gap-4 p-5 pb-3">
        <span
          aria-hidden
          className="flex size-16 shrink-0 items-center justify-center rounded-full text-2xl font-semibold text-white"
          style={{ backgroundColor: color }}
        >
          {initials(card.name)}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <h2 className="line-clamp-2 text-3xl font-bold leading-tight break-words" dir="auto">
            {card.name}
          </h2>
          <span
            className="inline-flex w-fit max-w-full items-center gap-2 rounded-lg px-3 py-1 text-xl font-semibold"
            style={{ backgroundColor: `${color}2E` }}
          >
            <span
              aria-hidden
              className="size-3.5 shrink-0 rounded-full"
              style={{ backgroundColor: color }}
            />
            <span className="truncate" dir="auto">
              {card.status?.name ?? ti('noStatus')}
            </span>
          </span>
        </div>
        {card.status?.stage === 'won' ? (
          <Trophy className="size-8 shrink-0" style={{ color: LABEL_SWATCH.green }} aria-hidden />
        ) : null}
      </div>

      <dl className="flex flex-1 flex-col gap-3 px-5 pb-4">
        {fields.map((f) => (
          <div key={f.id}>
            <dt className="text-base text-muted" dir="auto">
              {f.label}
            </dt>
            <dd className="line-clamp-2 text-2xl font-medium break-words" dir="auto">
              {card.fields[f.id] || '—'}
            </dd>
          </div>
        ))}
        <div className="mt-auto rounded-xl bg-surface2 px-4 py-3">
          <dt className="text-base text-muted">
            {deal?.side === 'seller' ? t('askingPrice') : t('budget')}
          </dt>
          <dd className="text-3xl font-bold tabular-nums">
            {hasValue ? money.format(deal.valueMinor ?? 0, deal.currency) : '—'}
          </dd>
        </div>
      </dl>

      <div className="flex items-center gap-2 border-t border-line px-5 py-3 text-lg text-muted">
        <UserRound className="size-5 shrink-0" aria-hidden />
        <span className="truncate">{holder}</span>
      </div>
    </article>
  );
}

function WallSettings({
  fields,
  prefs,
  onSave,
  onClose,
}: {
  fields: ClientFieldView[];
  prefs: WallPrefs;
  onSave: (p: WallPrefs) => void;
  onClose: () => void;
}) {
  const t = useTranslations('boardWall');
  const chosen = prefs.fields ?? fields.filter((f) => f.onCard).map((f) => f.id);
  const toggle = (id: string) => {
    const next = chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id];
    onSave({ ...prefs, fields: next });
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('settings')}
      description={t('settingsHelp')}
    >
      <div className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t('detailsShown')}</legend>
          {fields.length === 0 ? <p className="text-sm text-muted">{t('noFields')}</p> : null}
          {fields.map((f) => (
            <label key={f.id} className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={chosen.includes(f.id)}
                onChange={() => {
                  toggle(f.id);
                }}
                className="size-4 accent-[var(--fd-primary)]"
              />
              <span dir="auto">{f.label}</span>
            </label>
          ))}
          <p className="text-xs text-muted">{t('budgetNote')}</p>
        </fieldset>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={prefs.showClosed}
            onChange={(e) => {
              onSave({ ...prefs, showClosed: e.target.checked });
            }}
            className="size-4 accent-[var(--fd-primary)]"
          />
          {t('showClosed')}
        </label>
        <p className="text-xs text-muted">{t('savedHere')}</p>
      </div>
    </Dialog>
  );
}
