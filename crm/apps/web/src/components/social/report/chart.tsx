'use client';

import { useFormatter } from 'next-intl';
import { useState } from 'react';
import { cn } from '../../ui/cn';

export interface ChartSeries<K extends string> {
  key: K;
  label: string;
  color: string;
}

/** A round top for the axis, with a middle line. */
function scale(max: number): number[] {
  if (max <= 1) return [0, 1];
  if (max <= 4) return Array.from({ length: max + 1 }, (_, i) => i);
  const power = 10 ** Math.floor(Math.log10(max));
  const top = [1, 2, 4, 6, 8, 10].map((m) => m * power).find((v) => v >= max) ?? max;
  return [0, top / 2, top];
}

/**
 * Columns over time: stacked when there is more than one series, on one axis. Hover, touch or the
 * arrow keys show a day's figures; a day without a figure says so and draws nothing.
 */
export function Columns<K extends string>({
  title,
  points,
  series,
  missing,
  wide,
}: {
  title: string;
  points: { label: string; short?: string; values: Record<K, number | null> }[];
  series: ChartSeries<K>[];
  /** What to say when a day has no figure. */
  missing: string;
  wide?: boolean;
}) {
  const f = useFormatter();
  const [at, setAt] = useState<number | null>(null);
  const sum = (v: Record<K, number | null>) => series.reduce((n, s) => n + (v[s.key] ?? 0), 0);
  const ticks = scale(Math.max(0, ...points.map((p) => sum(p.values))));
  const top = ticks.at(-1) ?? 1;
  const compact = top >= 10_000;
  const tick = (n: number) => f.number(n, compact ? { notation: 'compact' } : {});
  const every = Math.ceil(points.length / (wide ? 12 : 7));
  const active = at === null ? null : points[at];
  const describe = (p: (typeof points)[number]) =>
    series
      .map((s) => {
        const v = p.values[s.key];
        return `${s.label}: ${v === null ? missing : f.number(v)}`;
      })
      .join(', ');
  const move = (by: number) => {
    setAt((i) =>
      Math.min(points.length - 1, Math.max(0, (i ?? (by > 0 ? -1 : points.length)) + by)),
    );
  };
  return (
    <figure className="flex min-w-0 flex-col gap-2">
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{title}</span>
        {series.length > 1 ? (
          <span className="flex flex-wrap gap-3 text-xs text-muted">
            {series.map((s) => (
              <span key={s.key} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="size-2.5 rounded-sm"
                  style={{ backgroundColor: s.color }}
                />
                {s.label}
              </span>
            ))}
          </span>
        ) : null}
      </figcaption>
      <div className="flex gap-2" dir="ltr">
        <div className="relative w-9 shrink-0 text-end text-[11px] text-muted tabular-nums">
          <div className="absolute inset-x-0 top-0 h-40">
            {ticks.map((n) => (
              <span
                key={n}
                className="absolute end-0 translate-y-1/2"
                style={{ bottom: `${String((n / top) * 100)}%` }}
              >
                {tick(n)}
              </span>
            ))}
          </div>
        </div>
        <div className="min-w-0 flex-1">
          {/* A focusable picture: the arrow keys walk through the days. */}
          <div
            className="relative h-40 rounded-sm"
            role="slider"
            tabIndex={0}
            aria-label={title}
            aria-valuemin={1}
            aria-valuemax={points.length}
            aria-valuenow={(at ?? 0) + 1}
            aria-valuetext={
              active ? `${active.label}. ${describe(active)}` : (points[0]?.label ?? title)
            }
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') move(1);
              else if (e.key === 'ArrowLeft') move(-1);
              else if (e.key === 'Escape') setAt(null);
              else return;
              e.preventDefault();
            }}
            onBlur={() => {
              setAt(null);
            }}
            onPointerLeave={() => {
              setAt(null);
            }}
          >
            {ticks.map((n) => (
              <span
                key={n}
                aria-hidden
                className="absolute inset-x-0 h-px bg-line"
                style={{ bottom: `${String((n / top) * 100)}%` }}
              />
            ))}
            <div className="absolute inset-0 flex items-end">
              {points.map((p, i) => {
                const drawn = series.filter((s) => (p.values[s.key] ?? 0) > 0);
                return (
                  <div
                    key={p.label}
                    className={cn(
                      'flex h-full min-w-0 flex-1 items-end justify-center',
                      at === i && 'bg-surface2/70',
                    )}
                    onPointerEnter={() => {
                      setAt(i);
                    }}
                    onPointerDown={() => {
                      setAt(i);
                    }}
                  >
                    <div
                      className="flex w-3/5 max-w-6 min-w-0.5 flex-col-reverse gap-0.5"
                      style={{ height: `${String((sum(p.values) / top) * 100)}%` }}
                    >
                      {drawn.map((s, j) => (
                        <span
                          key={s.key}
                          className={cn(
                            'min-h-px w-full basis-0',
                            j === drawn.length - 1 && 'rounded-t',
                          )}
                          style={{ backgroundColor: s.color, flexGrow: p.values[s.key] ?? 0 }}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            {active && at !== null ? (
              <div
                aria-hidden
                className="pointer-events-none absolute top-0 z-10 w-max max-w-56 -translate-x-1/2 rounded-lg border border-line bg-surface p-2 text-xs shadow-md"
                style={{
                  left: `clamp(5.5rem, ${String(((at + 0.5) / points.length) * 100)}%, calc(100% - 5.5rem))`,
                }}
              >
                <p className="mb-1 font-medium">{active.label}</p>
                {series.map((s) => (
                  <p key={s.key} className="flex items-center gap-1.5">
                    <span className="size-2 rounded-sm" style={{ backgroundColor: s.color }} />
                    <span className="flex-1 text-muted">{s.label}</span>
                    <span className="font-medium tabular-nums">
                      {active.values[s.key] === null
                        ? missing
                        : f.number(active.values[s.key] ?? 0)}
                    </span>
                  </p>
                ))}
              </div>
            ) : null}
          </div>
          <div className="mt-1 flex text-[11px] text-muted" aria-hidden>
            {points.map((p, i) =>
              i % every === 0 ? (
                <span
                  key={p.label}
                  className="min-w-0 truncate text-center"
                  style={{ flex: `${String(Math.min(every, points.length - i))} 1 0` }}
                >
                  {p.short ? (
                    <>
                      <span className="sm:hidden">{p.short}</span>
                      <span className="max-sm:hidden">{p.label}</span>
                    </>
                  ) : (
                    p.label
                  )}
                </span>
              ) : null,
            )}
          </div>
        </div>
      </div>
    </figure>
  );
}
