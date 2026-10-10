'use client';

import { useQuery } from '@tanstack/react-query';
import { Activity, Bot, Maximize2, Minimize2, TrendingDown, TrendingUp } from 'lucide-react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { useDates } from '@/lib/format';
import { cn } from '../ui/cn';
import { Icon3D } from './icon-3d';
import { portalApi, QueryState } from './portal-shell';

interface Snapshot {
  account: {
    login: string;
    server: string;
    company?: string;
    currency: string;
    leverage?: number;
    balance: number;
    equity: number;
    margin: number;
    freeMargin: number;
    profit: number;
  };
  positions: {
    ticket: string;
    symbol: string;
    type: 'buy' | 'sell';
    volume: number;
    openPrice: number;
    currentPrice: number;
    sl?: number;
    tp?: number;
    profit: number;
    openTime: string;
  }[];
  deals: {
    ticket: string;
    symbol: string;
    type: 'buy' | 'sell';
    volume: number;
    price: number;
    profit: number;
    time: string;
  }[];
}

interface Feed {
  id: string;
  name: string;
  /** The EA running on this account, when set. */
  eaName: string | null;
  updatedAt: string | null;
  online: boolean;
  snapshot: Snapshot | null;
  history: { t: string; equity: number; balance: number }[];
  /** True while the live MT5 screen of this account is being filmed on our server. */
  screen: boolean;
}

/**
 * Glides a number from its last value to the new one, and says which way it moved so the
 * figure can flash green or red. Jumps straight there for people who ask for reduced motion.
 */
function useTween(
  value: number,
  ms = 900,
): { shown: number; dir: 'up' | 'down' | null; tick: number } {
  const [shown, setShown] = useState(value);
  const [dir, setDir] = useState<'up' | 'down' | null>(null);
  const [tick, setTick] = useState(0);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (start === value) return;
    setDir(value > start ? 'up' : 'down');
    setTick((n) => n + 1);
    from.current = value;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(value);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / ms);
      const ease = 1 - (1 - k) ** 3;
      setShown(start + (value - start) * ease);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [value, ms]);
  return { shown, dir, tick };
}

/** Equity over the last week: a glowing line that draws itself in, with a live dot at the end. */
function EquityChart({
  points,
  label,
}: {
  points: { t: string; equity: number }[];
  label: string;
}) {
  const id = useId().replace(/:/g, '');
  if (points.length < 2) return null;
  const w = 600;
  const h = 160;
  const values = points.map((p) => p.equity);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const xy = points.map((p, i) => ({
    x: (i / (points.length - 1)) * w,
    y: h - 12 - ((p.equity - min) / span) * (h - 28),
  }));
  const d = xy.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const last = xy[xy.length - 1] ?? { x: w, y: h / 2 };
  const up = (values[values.length - 1] ?? 0) >= (values[0] ?? 0);
  const c1 = up ? '#34d399' : '#fb7185';
  const c2 = up ? '#22d3ee' : '#f59e0b';
  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${String(w)} ${String(h)}`}
        className="h-36 w-full sm:h-44"
        role="img"
        aria-label={label}
        preserveAspectRatio="none"
      >
        <defs>
          <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={c1} stopOpacity="0.45" />
            <stop offset="100%" stopColor={c1} stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`${id}-line`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#2f7bff" />
            <stop offset="55%" stopColor={c2} />
            <stop offset="100%" stopColor={c1} />
          </linearGradient>
          <filter id={`${id}-glow`} x="-10%" y="-30%" width="120%" height="160%">
            <feGaussianBlur stdDeviation="4" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {[0.25, 0.5, 0.75].map((k) => (
          <line
            key={k}
            x1="0"
            x2={w}
            y1={h * k}
            y2={h * k}
            stroke="rgb(148 163 184 / 0.12)"
            strokeDasharray="4 6"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <path d={`${d} L${String(w)},${String(h)} L0,${String(h)} Z`} fill={`url(#${id}-fill)`} />
        <path
          d={d}
          pathLength={1}
          className="px-chart-line"
          stroke={`url(#${id}-line)`}
          fill="none"
          strokeWidth="2.5"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
          filter={`url(#${id}-glow)`}
        />
      </svg>
      {/* The live dot sits outside the stretched SVG so it stays round. */}
      <span
        className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
        style={{
          left: `${String((last.x / w) * 100)}%`,
          top: `${String((last.y / h) * 100)}%`,
          background: c1,
          boxShadow: `0 0 12px ${c1}`,
        }}
        aria-hidden
      >
        <span className="px-dot-pulse absolute inset-0 rounded-full" style={{ background: c1 }} />
      </span>
    </div>
  );
}

/** How often the live MT5 picture is refreshed while the page is visible. */
const PICTURE_EVERY_MS = 700;

/**
 * The live MT5 screen of one of our accounts, as filmed on our server: a JPEG fetched about
 * every 0.7 s. The next picture is loaded off-screen and swapped in only once complete, so it
 * never flickers; nothing is fetched while the tab is hidden.
 */
function ScreenPicture({ id, name, full }: { id: string; name: string; full: boolean }) {
  const t = useTranslations('live');
  const [src, setSrc] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let alive = true;
    let timer = 0;
    const next = () => {
      if (!alive) return;
      if (document.hidden) {
        timer = window.setTimeout(next, PICTURE_EVERY_MS);
        return;
      }
      const url = `/api/v1/portal/store/live/${id}/frame?t=${String(Date.now())}`;
      const img = new Image();
      img.onload = () => {
        if (!alive) return;
        setSrc(url);
        setStale(false);
        timer = window.setTimeout(next, PICTURE_EVERY_MS);
      };
      img.onerror = () => {
        if (!alive) return;
        setStale(true);
        timer = window.setTimeout(next, PICTURE_EVERY_MS * 4);
      };
      img.src = url;
    };
    next();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [id]);

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-xl border border-cyan-300/30 bg-black shadow-[0_0_30px_-12px_#22d3ee]',
        full ? 'flex-1' : 'aspect-video',
      )}
    >
      {src ? (
        <img
          src={src}
          alt={t('screenAlt', { name })}
          className={cn('size-full object-contain transition-opacity', stale && 'opacity-60')}
          draggable={false}
        />
      ) : (
        <div className="grid size-full place-items-center text-sm text-muted">
          {t('screenLoading')}
        </div>
      )}
    </div>
  );
}

/** One trading account on the big screen. */
function LiveScreen({ feed }: { feed: Feed }) {
  const t = useTranslations('live');
  const f = useFormatter();
  const locale = useLocale();
  const { relative } = useDates();
  const s = feed.snapshot;
  const equity = useTween(s?.account.equity ?? 0);
  const money = (v: number, currency: string) =>
    f.number(v, { style: 'currency', currency, maximumFractionDigits: 2 });
  const num = (v: number) =>
    new Intl.NumberFormat(locale === 'ar' ? 'ar-AE' : 'en-US', { maximumFractionDigits: 5 }).format(
      v,
    );
  const tone = (v: number) => (v > 0 ? 'text-success' : v < 0 ? 'text-danger' : 'text-muted');
  const pill = (v: number) => (v > 0 ? 'px-pill-up' : v < 0 ? 'px-pill-down' : 'text-muted');
  const frame = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const sync = () => {
      setFull(document.fullscreenElement === frame.current);
    };
    document.addEventListener('fullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
    };
  }, []);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void frame.current?.requestFullscreen().catch(() => undefined);
  };

  return (
    <div className="px-live" ref={frame}>
      <div className="px-screen flex flex-col gap-5 p-4 sm:p-6">
        <div className="px-screen-grid" aria-hidden />
        <span className="px-corner tl" aria-hidden />
        <span className="px-corner tr" aria-hidden />
        <span className="px-corner bl" aria-hidden />
        <span className="px-corner br" aria-hidden />

        <div className="relative flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-lg font-bold tracking-wide sm:text-xl">{feed.name}</h3>
            {feed.eaName ? (
              <p className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-amber-300/40 bg-amber-300/10 px-2.5 py-0.5 text-xs font-semibold text-amber-100">
                <Bot className="size-3.5" aria-hidden />
                {t('eaRunning', { ea: feed.eaName })}
              </p>
            ) : null}
            {s ? (
              <p className="text-xs text-muted" dir="ltr">
                {s.account.company ? `${s.account.company} · ` : ''}
                {s.account.server}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span
              className={cn(
                'px-live-chip inline-flex items-center gap-2 rounded-full px-3 py-1 font-bold tracking-[0.2em] uppercase',
                !(feed.online || feed.screen) && 'off',
              )}
            >
              <span
                className={cn('px-beacon', !(feed.online || feed.screen) && 'off')}
                aria-hidden
              />
              {feed.online || feed.screen ? t('live') : t('offline')}
            </span>
            {feed.updatedAt ? (
              <span aria-live="polite">{t('updated', { when: relative(feed.updatedAt) })}</span>
            ) : null}
            <button
              type="button"
              onClick={toggleFull}
              className="inline-flex items-center gap-1.5 rounded-full border border-cyan-300/40 bg-cyan-300/10 px-3 py-1 font-semibold text-cyan-100 shadow-[0_0_14px_-6px_#22d3ee] hover:bg-cyan-300/20"
            >
              {full ? (
                <Minimize2 className="size-3.5" aria-hidden />
              ) : (
                <Maximize2 className="size-3.5" aria-hidden />
              )}
              {full ? t('exitFullScreen') : t('fullScreen')}
            </button>
          </div>
        </div>

        {feed.screen ? <ScreenPicture id={feed.id} name={feed.name} full={full} /> : null}

        {s ? (
          <>
            <div className="relative flex flex-col gap-1">
              <p className="text-xs font-semibold tracking-[0.25em] text-muted uppercase">
                {t('equity')}
              </p>
              <p
                key={equity.tick}
                className={cn(
                  'text-4xl font-extrabold tabular-nums sm:text-5xl',
                  equity.dir === 'up' && 'px-flash-up',
                  equity.dir === 'down' && 'px-flash-down',
                )}
              >
                <span className="px-big">{money(equity.shown, s.account.currency)}</span>
              </p>
              <p
                className={cn(
                  'inline-flex items-center gap-1 text-sm font-semibold tabular-nums',
                  tone(s.account.profit),
                )}
              >
                {s.account.profit >= 0 ? (
                  <TrendingUp className="size-4" aria-hidden />
                ) : (
                  <TrendingDown className="size-4" aria-hidden />
                )}
                {t('profit')}: {money(s.account.profit, s.account.currency)}
              </p>
            </div>

            {s.positions.length ? (
              <div className="px-tape relative -mx-4 py-2 sm:-mx-6" aria-hidden>
                <div
                  className="px-tape-track"
                  style={{
                    ['--px-tape-speed' as string]: `${String(Math.max(18, s.positions.length * 7))}s`,
                  }}
                >
                  {[0, 1].map((copy) =>
                    s.positions.map((p) => (
                      <span
                        key={`${String(copy)}-${p.ticket}`}
                        className="flex shrink-0 items-center gap-2 px-5 text-sm whitespace-nowrap"
                        dir="ltr"
                      >
                        <span className="font-bold">{p.symbol}</span>
                        <span className={p.type === 'buy' ? 'text-success' : 'text-danger'}>
                          {p.type === 'buy' ? '▲' : '▼'} {num(p.currentPrice)}
                        </span>
                        <span
                          className={cn(
                            'rounded-md px-1.5 py-0.5 text-xs tabular-nums',
                            pill(p.profit),
                          )}
                        >
                          {money(p.profit, s.account.currency)}
                        </span>
                        <span className="text-muted/50">◆</span>
                      </span>
                    )),
                  )}
                </div>
              </div>
            ) : null}

            <dl className="relative grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(
                [
                  ['balance', s.account.balance, '#2f7bff'],
                  ['equity', s.account.equity, '#34d399'],
                  ['profit', s.account.profit, s.account.profit < 0 ? '#fb7185' : '#f5b82e'],
                  ['freeMargin', s.account.freeMargin, '#a78bfa'],
                ] as const
              ).map(([k, v, c]) => (
                <div key={k} className="px-tile p-3" style={{ ['--c' as string]: c }}>
                  <dt className="text-xs text-muted">{t(k)}</dt>
                  <dd
                    className={cn(
                      'mt-0.5 truncate text-base font-bold tabular-nums sm:text-lg',
                      k === 'profit' && tone(v),
                    )}
                  >
                    {money(v, s.account.currency)}
                  </dd>
                </div>
              ))}
            </dl>

            <EquityChart points={feed.history} label={t('chart')} />

            <div className="relative">
              <p className="mb-2 font-semibold">{t('open', { count: s.positions.length })}</p>
              {s.positions.length ? (
                <>
                  {/* Phones: one card per trade. */}
                  <ul className="flex flex-col gap-2 sm:hidden">
                    {s.positions.map((p) => (
                      <li
                        key={p.ticket}
                        className="flex items-center justify-between gap-3 rounded-xl border border-line bg-white/[0.03] px-3 py-2"
                      >
                        <div className="min-w-0">
                          <p className="font-bold" dir="ltr">
                            {p.symbol}{' '}
                            <span
                              className={cn(
                                'text-xs font-semibold',
                                p.type === 'buy' ? 'text-success' : 'text-danger',
                              )}
                            >
                              {t(p.type)} {num(p.volume)}
                            </span>
                          </p>
                          <p className="text-xs text-muted tabular-nums" dir="ltr">
                            {num(p.openPrice)} → {num(p.currentPrice)}
                          </p>
                        </div>
                        <span
                          className={cn(
                            'rounded-lg px-2 py-1 text-sm font-bold tabular-nums',
                            pill(p.profit),
                          )}
                        >
                          {money(p.profit, s.account.currency)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div className="hidden overflow-x-auto sm:block">
                    <table className="w-full text-sm">
                      <caption className="sr-only">
                        {t('open', { count: s.positions.length })}
                      </caption>
                      <thead className="text-xs tracking-wider text-muted uppercase">
                        <tr>
                          <th className="py-1.5 text-start font-medium">{t('symbol')}</th>
                          <th className="py-1.5 text-start font-medium">{t('side')}</th>
                          <th className="py-1.5 text-end font-medium">{t('volume')}</th>
                          <th className="py-1.5 text-end font-medium">{t('openPrice')}</th>
                          <th className="py-1.5 text-end font-medium">{t('price')}</th>
                          <th className="py-1.5 text-end font-medium">{t('profit')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {s.positions.map((p) => (
                          <tr key={p.ticket} className="border-t border-line">
                            <td className="py-2 font-bold" dir="ltr">
                              {p.symbol}
                            </td>
                            <td>
                              <span
                                className={cn(
                                  'rounded-md px-2 py-0.5 text-xs font-bold uppercase',
                                  p.type === 'buy' ? 'px-pill-up' : 'px-pill-down',
                                )}
                              >
                                {t(p.type)}
                              </span>
                            </td>
                            <td className="text-end tabular-nums">{num(p.volume)}</td>
                            <td className="text-end tabular-nums">{num(p.openPrice)}</td>
                            <td className="text-end tabular-nums">{num(p.currentPrice)}</td>
                            <td className="text-end">
                              <span
                                className={cn(
                                  'rounded-md px-2 py-0.5 font-bold tabular-nums',
                                  pill(p.profit),
                                )}
                              >
                                {money(p.profit, s.account.currency)}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : null}
            </div>

            {s.deals.length ? (
              <details className="relative rounded-xl border border-line bg-white/[0.02] px-3 py-2">
                <summary className="cursor-pointer text-sm font-medium">
                  {t('recent', { count: s.deals.length })}
                </summary>
                <ul className="mt-2 flex flex-col gap-1 text-sm">
                  {s.deals.slice(0, 20).map((d) => (
                    <li
                      key={d.ticket}
                      className="flex justify-between gap-3 border-t border-line pt-1"
                    >
                      <span dir="ltr">
                        {d.symbol} · {t(d.type)} {num(d.volume)}
                      </span>
                      <span className={cn('tabular-nums', tone(d.profit))}>
                        {money(d.profit, s.account.currency)}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        ) : feed.screen ? null : (
          <p className="relative text-sm text-muted">{t('waiting')}</p>
        )}
      </div>
    </div>
  );
}

/** The big screen before any account reports: same frame, waiting for the first signal. */
function StandbyScreen({ text, label }: { text: string; label: string }) {
  return (
    <div className="px-live">
      <div className="px-screen flex min-h-56 flex-col items-center justify-center gap-4 p-6 text-center sm:min-h-72">
        <div className="px-screen-grid" aria-hidden />
        <span className="px-corner tl" aria-hidden />
        <span className="px-corner tr" aria-hidden />
        <span className="px-corner bl" aria-hidden />
        <span className="px-corner br" aria-hidden />
        <svg
          viewBox="0 0 600 80"
          preserveAspectRatio="none"
          className="absolute inset-x-0 bottom-6 h-16 w-full opacity-40"
          aria-hidden
        >
          <path
            d="M0,60 C60,60 80,20 140,30 S240,70 300,40 S420,10 480,30 S560,50 600,20"
            pathLength={1}
            className="px-chart-line"
            stroke="#22d3ee"
            strokeWidth="2"
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <Icon3D icon={Activity} tone="red" size="lg" bob />
        <span className="px-live-chip off relative inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-bold tracking-[0.2em] uppercase">
          <span className="px-beacon off" aria-hidden />
          {label}
        </span>
        <p className="relative max-w-sm text-sm text-muted">{text}</p>
      </div>
    </div>
  );
}

/** Our own MT5 accounts, live (item 18). Refreshes every 5 seconds while the page is open. */
export function LiveTrading() {
  const t = useTranslations('live');
  const feeds = useQuery({
    queryKey: ['portal', 'live'],
    queryFn: () => portalApi<Feed[]>('/portal/store/live'),
    refetchInterval: 5000,
  });
  const [picked, setPicked] = useState<string | null>(null);
  const list = feeds.data ?? [];
  const shown = list.find((f) => f.id === picked) ?? list[0];

  return (
    <section aria-labelledby="live-title" className="flex flex-col gap-4">
      <h2 id="live-title" className="flex items-center gap-3 text-xl font-bold sm:text-2xl">
        <span
          className="px-orb size-10"
          style={{ ['--c1' as string]: '#ef4444', ['--c2' as string]: '#ec4899' }}
        >
          <Activity className="size-5" aria-hidden />
        </span>
        <span className="px-title">{t('title')}</span>
      </h2>
      <QueryState
        query={feeds}
        empty={
          feeds.data?.length === 0 ? (
            <StandbyScreen text={t('none')} label={t('offline')} />
          ) : undefined
        }
      >
        <div className="flex flex-col gap-4">
          {list.length > 1 ? (
            <div role="group" aria-label={t('pick')} className="flex flex-wrap gap-2">
              {list.map((feed) => (
                <button
                  key={feed.id}
                  type="button"
                  aria-pressed={feed.id === shown?.id}
                  onClick={() => {
                    setPicked(feed.id);
                  }}
                  className={cn(
                    'px-feed-tab inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-semibold',
                    feed.id === shown?.id ? 'is-on' : 'border-line text-muted',
                  )}
                >
                  <span
                    className={cn('px-beacon', !(feed.online || feed.screen) && 'off')}
                    aria-hidden
                  />
                  <span className="flex flex-col items-start leading-tight">
                    {feed.name}
                    {feed.eaName ? (
                      <span className="text-[11px] font-medium opacity-75">{feed.eaName}</span>
                    ) : null}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          {shown ? <LiveScreen key={shown.id} feed={shown} /> : null}
        </div>
      </QueryState>
    </section>
  );
}
