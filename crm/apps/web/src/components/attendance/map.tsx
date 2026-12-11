'use client';

import type { GeoView } from '@flydesk/shared';
import { Minus, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '../ui/cn';

const TILE = 256;
const MIN_ZOOM = 2;
const MAX_ZOOM = 18;
const PAD = 40;

export type MarkerTone = 'in' | 'out' | 'live';

export interface MapMarker {
  id: string;
  latitude: number;
  longitude: number;
  tone: MarkerTone;
  /** One or two letters drawn inside the pin. */
  glyph: string;
  title: string;
}

const TONE: Record<MarkerTone, string> = {
  in: 'var(--fd-success, #15803d)',
  out: 'var(--fd-danger, #b91c1c)',
  live: 'var(--fd-primary, #008069)',
};

/** Web Mercator: degrees → pixels of the whole world at `zoom`. */
export function project(lat: number, lng: number, zoom: number): [number, number] {
  const size = TILE * 2 ** zoom;
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return [((lng + 180) / 360) * size, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size];
}

/** The closest zoom that shows every point in a box of w × h pixels. */
export function fitZoom(points: readonly GeoView[], w: number, h: number): number {
  if (points.length < 2) return 15;
  for (let z = 17; z > MIN_ZOOM; z--) {
    const px = points.map((p) => project(p.latitude, p.longitude, z));
    const xs = px.map((p) => p[0]);
    const ys = px.map((p) => p[1]);
    if (
      Math.max(...xs) - Math.min(...xs) <= w - 2 * PAD &&
      Math.max(...ys) - Math.min(...ys) <= h - 2 * PAD
    )
      return z;
  }
  return MIN_ZOOM;
}

function centreOf(points: readonly GeoView[], zoom: number): [number, number] {
  const px = points.map((p) => project(p.latitude, p.longitude, zoom));
  const xs = px.map((p) => p[0]);
  const ys = px.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

export function tileSrc(template: string, z: number, x: number, y: number): string {
  return template
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y))
    .replace('{s}', 'abc'[(x + y) % 3] ?? 'a');
}

/**
 * A small map without any map library: tiles from the business's tile server (OpenStreetMap by
 * default), pins for sign-in, sign-out and live points, and the route as a line. Drag to move,
 * buttons to zoom. The same places are always listed in text next to it.
 */
export function GeoMap({
  markers,
  route = [],
  tileUrl,
  attribution,
  label,
  className,
}: {
  markers: readonly MapMarker[];
  route?: readonly GeoView[];
  tileUrl: string;
  attribution: string;
  label: string;
  className?: string;
}) {
  const t = useTranslations('attendance');
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const all = useMemo<GeoView[]>(
    () => [...markers.map((m) => ({ ...m, accuracyM: null })), ...route],
    [markers, route],
  );
  const [view, setView] = useState<{ zoom: number; centre: [number, number] } | null>(null);
  const drag = useRef<{ x: number; y: number; centre: [number, number] } | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  // Fit to the points whenever they change or the box first gets a size, but not on drags.
  const key = all.map((p) => `${p.latitude.toFixed(5)},${p.longitude.toFixed(5)}`).join('|');
  useEffect(() => {
    if (!size.w || !all.length) return;
    const zoom = fitZoom(all, size.w, size.h);
    setView({ zoom, centre: centreOf(all, zoom) });
  }, [key, size.w > 0]);

  const zoomBy = (d: number) => {
    setView((v) => {
      if (!v) return v;
      const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, v.zoom + d));
      const f = 2 ** (zoom - v.zoom);
      return { zoom, centre: [v.centre[0] * f, v.centre[1] * f] };
    });
  };

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!view || (e.target as HTMLElement).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, centre: view.centre };
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    setView((v) =>
      v ? { ...v, centre: [d.centre[0] - (e.clientX - d.x), d.centre[1] - (e.clientY - d.y)] } : v,
    );
  };
  const onUp = () => {
    drag.current = null;
  };

  let content = null;
  if (view && size.w) {
    const { zoom, centre } = view;
    const left = centre[0] - size.w / 2;
    const top = centre[1] - size.h / 2;
    const n = 2 ** zoom;
    const tiles: { k: string; src: string; x: number; y: number }[] = [];
    for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + size.w) / TILE); tx++) {
      for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + size.h) / TILE); ty++) {
        if (ty < 0 || ty >= n) continue;
        const wx = ((tx % n) + n) % n;
        tiles.push({
          k: `${zoom}/${tx}/${ty}`,
          src: tileSrc(tileUrl, zoom, wx, ty),
          x: tx * TILE - left,
          y: ty * TILE - top,
        });
      }
    }
    const screen = (p: { latitude: number; longitude: number }): [number, number] => {
      const [x, y] = project(p.latitude, p.longitude, zoom);
      return [x - left, y - top];
    };
    const line = route.map((p) => screen(p).join(',')).join(' ');
    content = (
      <>
        {tiles.map((tile) => (
          <img
            key={tile.k}
            src={tile.src}
            alt=""
            width={TILE}
            height={TILE}
            draggable={false}
            loading="lazy"
            referrerPolicy="strict-origin-when-cross-origin"
            onError={(e) => {
              // A tile that does not load leaves the plain background, not a broken image.
              e.currentTarget.style.visibility = 'hidden';
            }}
            className="pointer-events-none absolute max-w-none select-none"
            style={{ left: tile.x, top: tile.y }}
          />
        ))}
        <svg className="pointer-events-none absolute inset-0" width={size.w} height={size.h}>
          {route.length > 1 ? (
            <polyline
              points={line}
              fill="none"
              stroke="var(--fd-primary, #008069)"
              strokeWidth={4}
              strokeLinejoin="round"
              strokeLinecap="round"
              opacity={0.85}
            />
          ) : null}
          {route.map((p, i) => {
            const [x, y] = screen(p);
            return (
              <circle key={i} cx={x} cy={y} r={3} fill="#fff" stroke="var(--fd-primary, #008069)" />
            );
          })}
          {markers.map((m) => {
            const [x, y] = screen(m);
            return (
              <g key={m.id} transform={`translate(${x},${y})`}>
                <title>{m.title}</title>
                <path
                  d="M0 0 C -4 -10 -12 -14 -12 -22 A 12 12 0 1 1 12 -22 C 12 -14 4 -10 0 0 Z"
                  fill={TONE[m.tone]}
                  stroke="#fff"
                  strokeWidth={2}
                />
                <text
                  y={-18}
                  textAnchor="middle"
                  fontSize={11}
                  fontWeight={700}
                  fill="#fff"
                  dominantBaseline="middle"
                >
                  {m.glyph}
                </text>
              </g>
            );
          })}
        </svg>
      </>
    );
  }

  return (
    <div
      ref={box}
      dir="ltr"
      role="img"
      aria-label={label}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      className={cn(
        'relative h-80 w-full touch-none overflow-hidden rounded-xl border border-line bg-surface2',
        drag.current ? 'cursor-grabbing' : 'cursor-grab',
        className,
      )}
    >
      {all.length ? (
        content
      ) : (
        <p className="flex h-full items-center justify-center p-4 text-center text-sm text-muted">
          {t('mapEmpty')}
        </p>
      )}
      {all.length ? (
        <div className="absolute end-2 top-2 flex flex-col overflow-hidden rounded-lg border border-line bg-surface shadow">
          <button
            type="button"
            className="p-2 hover:bg-surface2"
            aria-label={t('zoomIn')}
            onClick={() => {
              zoomBy(1);
            }}
          >
            <Plus className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            className="border-t border-line p-2 hover:bg-surface2"
            aria-label={t('zoomOut')}
            onClick={() => {
              zoomBy(-1);
            }}
          >
            <Minus className="size-4" aria-hidden />
          </button>
        </div>
      ) : null}
      {attribution ? (
        <span className="absolute end-0 bottom-0 rounded-tl bg-surface/80 px-1.5 py-0.5 text-[10px] text-muted">
          {attribution}
        </span>
      ) : null}
    </div>
  );
}
