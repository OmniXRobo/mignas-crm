'use client';

import { BellRing } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Card } from '../ui/card';
import { Switch } from '../ui/switch';
import { useCounts } from './hooks';

/**
 * New-message alerts for the chats a person answers (their own and the waiting queue): a count on
 * Chats and in the tab title, a short sound, and a desktop notification while the tab is in the
 * background. Each person switches the sound and desktop alerts on or off per device.
 */

const SOUND_KEY = 'fd_alert_sound';
const DESKTOP_KEY = 'fd_alert_desktop';
const listeners = new Set<() => void>();

function read(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

function write(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    // Private windows: the choice lasts until the tab closes.
  }
  for (const l of listeners) l();
}

function usePref(key: string, fallback: boolean): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => read(key, fallback),
    () => fallback,
  );
}

const canNotify = () => typeof Notification !== 'undefined';

/** Two soft tones, made in the browser (no sound file to load). */
function chime(): void {
  try {
    if (typeof AudioContext === 'undefined') return;
    const ctx = new AudioContext();
    const tone = (freq: number, start: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + start);
      gain.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + 0.25);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + start);
      osc.stop(ctx.currentTime + start + 0.3);
    };
    tone(880, 0);
    tone(1175, 0.15);
    setTimeout(() => void ctx.close(), 1000);
  } catch {
    // Sound is a courtesy; the badge still shows.
  }
}

/** Runs in the staff shell; returns the number for the Chats badge. */
export function useChatAlerts(enabled: boolean): number {
  const t = useTranslations('alerts');
  const router = useRouter();
  const counts = useCounts(enabled);
  const sound = usePref(SOUND_KEY, true);
  const desktop = usePref(DESKTOP_KEY, false);
  const unread = counts.data?.alertUnread ?? 0;
  const latest = counts.data?.latestInboundAt ?? null;
  const seen = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (!counts.data) return;
    const before = seen.current;
    seen.current = latest;
    // The first answer only sets the starting point; later ones with a newer message alert.
    if (before === undefined || !latest || (before && latest <= before)) return;
    if (sound) chime();
    if (desktop && canNotify() && Notification.permission === 'granted' && document.hidden) {
      const n = new Notification(t('title'), {
        body: t('body', { count: Math.max(unread, 1) }),
        tag: 'flydesk-chats',
        icon: '/icons/icon-192.png',
      });
      n.onclick = () => {
        window.focus();
        router.push('/inbox');
        n.close();
      };
    }
  }, [counts.data, latest, unread, sound, desktop, t, router]);

  // "(3) FlyDesk": the count shows on the browser tab too.
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\) /, '');
    document.title = unread ? `(${String(unread)}) ${base}` : base;
  });

  return enabled ? unread : 0;
}

export function AlertsCard() {
  const t = useTranslations('alerts');
  const sound = usePref(SOUND_KEY, true);
  const desktop = usePref(DESKTOP_KEY, false);
  const supported = canNotify();
  const blocked = supported && Notification.permission === 'denied';

  const toggleDesktop = async () => {
    if (desktop) {
      write(DESKTOP_KEY, false);
      return;
    }
    if (!supported) return;
    const permission =
      Notification.permission === 'default'
        ? await Notification.requestPermission()
        : Notification.permission;
    write(DESKTOP_KEY, permission === 'granted');
  };

  return (
    <Card className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <BellRing className="size-5" aria-hidden />
        {t('card')}
      </h2>
      <p className="text-sm text-muted">{t('help')}</p>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span>{t('sound')}</span>
        <Switch
          label={t('sound')}
          checked={sound}
          onCheckedChange={(on) => {
            write(SOUND_KEY, on);
            if (on) chime();
          }}
        />
      </div>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span>{t('desktop')}</span>
        <Switch
          label={t('desktop')}
          checked={desktop && !blocked}
          disabled={!supported || blocked}
          onCheckedChange={() => void toggleDesktop()}
        />
      </div>
      {!supported ? <p className="text-sm text-muted">{t('desktopUnsupported')}</p> : null}
      {blocked ? <p className="text-sm text-muted">{t('desktopBlocked')}</p> : null}
    </Card>
  );
}
