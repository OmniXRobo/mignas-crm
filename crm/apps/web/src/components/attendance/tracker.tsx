'use client';

import {
  MAX_POINTS_PER_UPLOAD,
  type MyAttendanceView,
  type TrackingPointsInput,
} from '@flydesk/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPin, MapPinOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { cn } from '../ui/cn';
import { attendanceSource, failureOf, type GeoFailure, toPoint } from './geo';

const QUEUE_KEY = 'fd-track-queue';
/** Points kept on the device while offline (about a day at a 5-minute interval). */
const QUEUE_MAX = 300;

type QueuedPoint = TrackingPointsInput['points'][number];

function readQueue(): QueuedPoint[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    return raw ? (JSON.parse(raw) as QueuedPoint[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(points: QueuedPoint[]): void {
  try {
    if (points.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(points.slice(-QUEUE_MAX)));
    else localStorage.removeItem(QUEUE_KEY);
  } catch {
    // Storage full or blocked: points are sent live only.
  }
}

export const MY_ATTENDANCE_KEY = ['attendance', 'me'] as const;

export function useMyAttendance(enabled: boolean) {
  return useQuery({
    queryKey: MY_ATTENDANCE_KEY,
    queryFn: () => api<MyAttendanceView>('/attendance/me'),
    enabled,
    refetchInterval: 60_000,
    retry: false,
  });
}

function hoursMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h)}:${String(m).padStart(2, '0')}`;
}

/**
 * Lives in the staff header (ADR 0048). Shows whether the person is signed in, and while the
 * business has tracking on, they agreed and they are signed in, sends their location every few
 * minutes, with a visible "Sharing location" sign. Browsers only give a location while the CRM is
 * open; points taken offline wait on the device and go up later.
 */
export function AttendanceIndicator({ enabled }: { enabled: boolean }) {
  const t = useTranslations('attendance');
  const qc = useQueryClient();
  const me = useMyAttendance(enabled);
  const [failure, setFailure] = useState<GeoFailure | null>(null);
  const latest = useRef<GeolocationPosition | null>(null);
  const lastSent = useRef(0);

  const data = me.data;
  const tracking = Boolean(data?.open && data.settings.trackingEnabled && data.consentAt);
  const interval = (data?.settings.trackingIntervalSec ?? 300) * 1000;

  useEffect(() => {
    if (!tracking) return;
    if (!('geolocation' in navigator)) {
      setFailure('unsupported');
      return;
    }
    let stopped = false;
    const flush = async () => {
      const queue = readQueue();
      if (!queue.length || stopped) return;
      const batch = queue.slice(0, MAX_POINTS_PER_UPLOAD);
      try {
        await api('/attendance/points', {
          method: 'POST',
          body: { points: batch, source: attendanceSource() } satisfies TrackingPointsInput,
        });
        const sent = new Set(batch.map((p) => p.at));
        writeQueue(readQueue().filter((p) => !sent.has(p.at)));
      } catch (e) {
        // Signed out, consent withdrawn or tracking switched off elsewhere: stop and forget.
        if (e instanceof ApiError && (e.status === 409 || e.status === 403 || e.status === 404)) {
          writeQueue([]);
          void qc.invalidateQueries({ queryKey: MY_ATTENDANCE_KEY });
        }
      }
    };
    const take = () => {
      const pos = latest.current;
      if (!pos || pos.timestamp <= lastSent.current) return;
      lastSent.current = pos.timestamp;
      writeQueue([...readQueue(), { ...toPoint(pos), at: new Date(pos.timestamp).toISOString() }]);
      void flush();
    };
    const watch = navigator.geolocation.watchPosition(
      (pos) => {
        const first = latest.current === null;
        latest.current = pos;
        setFailure(null);
        if (first) take();
      },
      (err) => {
        setFailure(failureOf(err));
      },
      { enableHighAccuracy: true, maximumAge: 30_000, timeout: 60_000 },
    );
    const timer = setInterval(take, interval);
    const online = () => void flush();
    window.addEventListener('online', online);
    void flush();
    return () => {
      stopped = true;
      navigator.geolocation.clearWatch(watch);
      clearInterval(timer);
      window.removeEventListener('online', online);
      latest.current = null;
    };
  }, [tracking, interval, qc]);

  if (!enabled || !data?.open) return null;
  return (
    <Link
      href="/attendance"
      className={cn(
        'flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-xs font-medium',
        tracking && failure ? 'text-warning' : 'text-success',
      )}
      title={tracking ? (failure ? t(`geo_${failure}`) : t('sharingHelp')) : undefined}
    >
      {tracking ? (
        failure ? (
          <MapPinOff className="size-3.5" aria-hidden />
        ) : (
          <MapPin className="size-3.5 motion-safe:animate-pulse" aria-hidden />
        )
      ) : (
        <span className="size-2 rounded-full bg-success" aria-hidden />
      )}
      <span>
        {tracking
          ? failure
            ? t('locationOff')
            : t('sharing')
          : t('signedInFor', { time: hoursMinutes(data.open.minutes) })}
      </span>
    </Link>
  );
}
