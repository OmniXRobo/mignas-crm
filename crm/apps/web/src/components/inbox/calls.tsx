'use client';

import type { CallConfig, CallView, ConversationDetail } from '@flydesk/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Mic, MicOff, Phone, PhoneOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { usePoll } from '@/lib/live';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { cn } from '../ui/cn';
import { formatDuration } from './bubble';
import { Avatar } from './chat-list';

/** Until realtime arrives, the app checks for incoming calls this often. */
const RING_POLL_MS = 2500;
const LIVE_POLL_MS = 2000;
const ENDED = new Set(['completed', 'missed', 'rejected', 'failed']);
/** Meta refuses our call until the customer allows calls from this number (error 138006). */
const NO_PERMISSION = /call permission/i;

interface Session {
  call: CallView;
  pc: RTCPeerConnection;
  mic: MediaStream;
  muted: boolean;
}

interface CallsApi {
  /** Calls the customer of this chat from the browser. */
  start: (c: ConversationDetail) => Promise<void>;
  busy: boolean;
}

const Ctx = createContext<CallsApi>({ start: () => Promise.resolve(), busy: false });
export const useCalls = (): CallsApi => useContext(Ctx);

/**
 * WhatsApp voice calls in the browser: rings for incoming calls anywhere in the app, answers them
 * with WebRTC, places calls, and shows the call bar. Meta takes the SDP in one piece, so we wait for
 * ICE gathering to finish before sending it (ADR 0018).
 */
export function CallCenter({ children }: { children: ReactNode }) {
  const me = useMe();
  const enabled = me.can('conversation.reply');
  const t = useTranslations('calls');
  const toast = useToast();
  const qc = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [placing, setPlacing] = useState(false);
  const [answering, setAnswering] = useState<string | null>(null);
  const [askFor, setAskFor] = useState<ConversationDetail | null>(null);
  const audio = useRef<HTMLAudioElement>(null);

  // A ring must show at once; live updates do that, polling is the safety net.
  const ringPoll = usePoll(RING_POLL_MS, 15_000);
  const config = useQuery({
    queryKey: ['calls', 'config'],
    queryFn: () => api<CallConfig>('/inbox/calls/config'),
    enabled,
    staleTime: Infinity,
  });
  const active = useQuery({
    queryKey: ['calls', 'active'],
    queryFn: () => api<CallView[]>('/inbox/calls/active'),
    enabled,
    refetchInterval: ringPoll,
  });
  const ringing =
    session || answering
      ? null
      : (active.data?.find((c) => c.direction === 'inbound' && c.status === 'ringing') ?? null);

  useRingtone(Boolean(ringing));

  const cleanup = useCallback((s: Session | null) => {
    if (!s) return;
    s.pc.close();
    for (const tr of s.mic.getTracks()) tr.stop();
  }, []);

  const end = useCallback(
    (note?: string) => {
      setSession((s) => {
        cleanup(s);
        return null;
      });
      if (note) toast(note, 'danger');
      void qc.invalidateQueries({ queryKey: ['calls'] });
      void qc.invalidateQueries({ queryKey: ['inbox'] });
    },
    [cleanup, qc, toast],
  );

  /** Microphone and a peer connection whose remote audio plays through our audio element. */
  const connect = useCallback(async (): Promise<{ pc: RTCPeerConnection; mic: MediaStream }> => {
    const mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    const pc = new RTCPeerConnection({ iceServers: config.data?.iceServers ?? [] });
    for (const track of mic.getAudioTracks()) pc.addTrack(track, mic);
    pc.ontrack = (e) => {
      if (audio.current && e.streams[0]) {
        audio.current.srcObject = e.streams[0];
        void audio.current.play().catch(() => undefined);
      }
    };
    return { pc, mic };
  }, [config.data]);

  const answer = useCallback(
    async (call: CallView) => {
      if (!call.remoteSdp) return;
      setAnswering(call.id);
      let parts: { pc: RTCPeerConnection; mic: MediaStream } | null = null;
      try {
        parts = await connect();
        await parts.pc.setRemoteDescription({ type: 'offer', sdp: call.remoteSdp });
        await parts.pc.setLocalDescription(await parts.pc.createAnswer());
        const sdp = await gathered(parts.pc);
        const live = await api<CallView>(`/inbox/calls/${call.id}/accept`, { body: { sdp } });
        setSession({ call: live, pc: parts.pc, mic: parts.mic, muted: false });
      } catch (e) {
        if (parts) cleanup({ call, ...parts, muted: false });
        toast(micMessage(e, t), 'danger');
        void qc.invalidateQueries({ queryKey: ['calls'] });
      } finally {
        setAnswering(null);
      }
    },
    [cleanup, connect, qc, t, toast],
  );

  const decline = useCallback(
    async (call: CallView) => {
      try {
        await api(`/inbox/calls/${call.id}/reject`, { method: 'POST' });
      } catch (e) {
        toast(e instanceof Error ? e.message : t('failed'), 'danger');
      }
      void qc.invalidateQueries({ queryKey: ['calls'] });
    },
    [qc, t, toast],
  );

  const start = useCallback(
    async (c: ConversationDetail) => {
      if (session || placing) return;
      setPlacing(true);
      let parts: { pc: RTCPeerConnection; mic: MediaStream } | null = null;
      try {
        parts = await connect();
        await parts.pc.setLocalDescription(await parts.pc.createOffer());
        const sdp = await gathered(parts.pc);
        const call = await api<CallView>(`/inbox/conversations/${c.id}/call`, {
          body: { clientId: crypto.randomUUID(), sdp },
        });
        if (call.status === 'failed') {
          cleanup({ call, ...parts, muted: false });
          if (NO_PERMISSION.test(call.error ?? '')) setAskFor(c);
          else toast(t('notConnected', { reason: call.error ?? '' }), 'danger');
          void qc.invalidateQueries({ queryKey: ['inbox'] });
          return;
        }
        setSession({ call, pc: parts.pc, mic: parts.mic, muted: false });
      } catch (e) {
        if (parts) parts.pc.close();
        if (parts) for (const tr of parts.mic.getTracks()) tr.stop();
        toast(micMessage(e, t), 'danger');
      } finally {
        setPlacing(false);
      }
    },
    [cleanup, connect, placing, qc, session, t, toast],
  );

  // Follow the live call: our call's answer SDP arrives by webhook; either side can end it.
  const sessionId = session?.call.id;
  useEffect(() => {
    if (!sessionId) return;
    let stopped = false;
    const tick = async () => {
      try {
        const call = await api<CallView>(`/inbox/calls/${sessionId}`);
        if (stopped) return;
        setSession((s) => {
          if (!s || s.call.id !== call.id) return s;
          if (
            call.direction === 'outbound' &&
            call.remoteSdp &&
            !s.pc.currentRemoteDescription &&
            s.pc.signalingState === 'have-local-offer'
          )
            void s.pc.setRemoteDescription({ type: 'answer', sdp: call.remoteSdp });
          return { ...s, call };
        });
        if (ENDED.has(call.status)) end();
      } catch {
        // A missed poll is retried on the next tick.
      }
    };
    const h = setInterval(() => void tick(), LIVE_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(h);
    };
  }, [sessionId, end]);

  const hangUp = useCallback(async () => {
    if (!session) return;
    try {
      await api(`/inbox/calls/${session.call.id}/hang-up`, { method: 'POST' });
    } finally {
      end();
    }
  }, [end, session]);

  const toggleMute = useCallback(() => {
    setSession((s) => {
      if (!s) return s;
      for (const tr of s.mic.getAudioTracks()) tr.enabled = s.muted;
      return { ...s, muted: !s.muted };
    });
  }, []);

  // Never leave the microphone on when the page goes away.
  useEffect(
    () => () => {
      setSession((s) => {
        cleanup(s);
        return null;
      });
    },
    [cleanup],
  );

  return (
    <Ctx.Provider value={{ start, busy: Boolean(session) || placing }}>
      {children}
      <audio ref={audio} autoPlay className="hidden" />
      {askFor ? (
        <AskPermission
          c={askFor}
          onClose={() => {
            setAskFor(null);
          }}
        />
      ) : null}
      {ringing ? (
        <CallCard call={ringing} title={t('incoming')}>
          <RoundButton label={t('decline')} tone="danger" onClick={() => void decline(ringing)}>
            <PhoneOff className="size-5" aria-hidden />
          </RoundButton>
          <RoundButton label={t('answer')} tone="primary" onClick={() => void answer(ringing)}>
            <Phone className="size-5" aria-hidden />
          </RoundButton>
        </CallCard>
      ) : answering || placing ? (
        <CallCard call={null} title={answering ? t('connecting') : t('calling')} />
      ) : session ? (
        <CallCard call={session.call} title={<LiveTitle call={session.call} />}>
          <RoundButton
            label={session.muted ? t('unmute') : t('mute')}
            tone="neutral"
            pressed={session.muted}
            onClick={toggleMute}
          >
            {session.muted ? (
              <MicOff className="size-5" aria-hidden />
            ) : (
              <Mic className="size-5" aria-hidden />
            )}
          </RoundButton>
          <RoundButton label={t('hangUp')} tone="danger" onClick={() => void hangUp()}>
            <PhoneOff className="size-5" aria-hidden />
          </RoundButton>
        </CallCard>
      ) : null}
    </Ctx.Provider>
  );
}

function LiveTitle({ call }: { call: CallView }) {
  const t = useTranslations('calls');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const h = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(h);
    };
  }, []);
  if (call.status === 'in_progress' && call.answeredAt)
    return (
      <span className="tabular-nums">
        {formatDuration(Math.max(0, Math.round((now - Date.parse(call.answeredAt)) / 1000)))}
      </span>
    );
  return <>{call.direction === 'outbound' ? t('ringing') : t('connecting')}</>;
}

function CallCard({
  call,
  title,
  children,
}: {
  call: CallView | null;
  title: ReactNode;
  children?: ReactNode;
}) {
  const t = useTranslations('calls');
  return (
    <section
      role="dialog"
      aria-live="assertive"
      aria-label={t('voiceCall')}
      className="fixed inset-x-3 bottom-20 z-50 mx-auto flex max-w-sm items-center gap-3 rounded-2xl border border-line bg-surface p-3 shadow-2xl md:inset-x-auto md:end-6 md:bottom-6"
    >
      {call ? <Avatar name={call.contact.displayName} /> : null}
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted">{t('voiceCall')}</p>
        {call ? (
          <Link
            href={`/inbox?c=${call.conversationId}`}
            className="block truncate font-semibold hover:underline"
            dir="auto"
          >
            {call.contact.displayName}
          </Link>
        ) : null}
        <p className="text-sm text-muted">{title}</p>
      </div>
      <div className="flex shrink-0 gap-2">{children}</div>
    </section>
  );
}

function RoundButton({
  label,
  tone,
  pressed,
  onClick,
  children,
}: {
  label: string;
  tone: 'primary' | 'danger' | 'neutral';
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'flex size-11 items-center justify-center rounded-full shadow',
        tone === 'primary' && 'bg-primary text-primary-fg hover:brightness-95',
        tone === 'danger' && 'bg-danger text-danger-fg hover:brightness-95',
        tone === 'neutral' && (pressed ? 'bg-surface2 text-danger' : 'bg-surface2 text-text'),
      )}
    >
      {children}
    </button>
  );
}

/** Our SDP once every candidate is in it (WhatsApp takes no trickled candidates). */
function gathered(pc: RTCPeerConnection, maxMs = 4000): Promise<string> {
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      const sdp = pc.localDescription?.sdp;
      if (sdp) resolve(sdp);
      else reject(new Error('No local description'));
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    // Enough candidates are usually in after a moment; do not keep the caller waiting.
    const timer = setTimeout(done, maxMs);
    pc.addEventListener('icegatheringstatechange', check);
    check();
  });
}

function micMessage(e: unknown, t: ReturnType<typeof useTranslations<'calls'>>): string {
  if (e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError'))
    return t('micDenied');
  if (e instanceof DOMException && e.name === 'NotFoundError') return t('noMic');
  return e instanceof Error ? e.message : t('failed');
}

/** A soft two-tone ring made with Web Audio (no sound files), while a call is ringing. */
function useRingtone(on: boolean) {
  useEffect(() => {
    if (!on || typeof AudioContext === 'undefined') return;
    const ctx = new AudioContext();
    const ring = () => {
      for (const [at, freq] of [
        [0, 440],
        [0.4, 480],
      ] as const) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, ctx.currentTime + at);
        gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + at + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.35);
        osc.connect(gain).connect(ctx.destination);
        osc.start(ctx.currentTime + at);
        osc.stop(ctx.currentTime + at + 0.4);
      }
    };
    ring();
    const h = setInterval(ring, 2500);
    return () => {
      clearInterval(h);
      void ctx.close();
    };
  }, [on]);
}

/** Offers to send the customer WhatsApp's "allow calls" request after Meta refused our call. */
function AskPermission({ c, onClose }: { c: ConversationDetail; onClose: () => void }) {
  const t = useTranslations('calls');
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      await api(`/inbox/conversations/${c.id}/call-permission`, {
        body: { clientId: crypto.randomUUID() },
      });
      toast(t('permissionSent'));
      void qc.invalidateQueries({ queryKey: ['inbox'] });
      onClose();
    } catch (e) {
      toast(e instanceof Error ? e.message : t('failed'), 'danger');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('noPermissionTitle', { name: c.contact.displayName })}
      description={t('noPermissionHelp')}
    >
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          {t('notNow')}
        </Button>
        <Button busy={busy} onClick={() => void send()}>
          {t('askPermission')}
        </Button>
      </div>
    </Dialog>
  );
}
