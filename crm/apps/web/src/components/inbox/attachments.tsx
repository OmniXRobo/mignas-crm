'use client';

import type { AttachmentView, MessageContent } from '@flydesk/shared';
import { Dialog as D } from 'radix-ui';
import {
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  Mic,
  Pause,
  Play,
  Video,
  X,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { cn } from '../ui/cn';
import { fileUrl, formatSize } from './files';

type MediaContent = Extract<
  MessageContent,
  { kind: 'image' | 'video' | 'audio' | 'document' | 'sticker' }
>;

/** A photo, video, audio clip, voice note or document inside a chat bubble. */
export function MediaView({ c, att }: { c: MediaContent; att: AttachmentView | undefined }) {
  const t = useTranslations('inbox');
  const locale = useLocale();
  const label = c.fileName ?? t(c.kind === 'audio' && c.voice ? 'kind_voice' : `kind_${c.kind}`);

  if (!att || att.status !== 'stored') {
    const Icon =
      c.kind === 'video'
        ? Video
        : c.kind === 'audio'
          ? Mic
          : c.kind === 'document'
            ? FileText
            : ImageIcon;
    return (
      <div className="flex items-center gap-2 rounded-md bg-surface2/70 p-2">
        <Icon className="size-5 shrink-0 text-muted" aria-hidden />
        <span className="min-w-0">
          <span className="block truncate font-medium">{label}</span>
          <span className="flex items-center gap-1 text-xs text-muted">
            {att?.status === 'failed' ? (
              t('mediaFailed')
            ) : (
              <>
                <Loader2 className="size-3 animate-spin" aria-hidden />
                {t('mediaSaving')}
              </>
            )}
          </span>
        </span>
      </div>
    );
  }

  const src = fileUrl(att.id);
  switch (c.kind) {
    case 'image':
    case 'sticker':
      return (
        <Photo
          src={src}
          alt={c.caption ?? label}
          download={fileUrl(att.id, true)}
          sticker={c.kind === 'sticker'}
        />
      );
    case 'video':
      return (
        // Captions come from the customer's own caption text, shown under the video.
        <video
          controls
          preload="metadata"
          src={src}
          className="max-h-80 w-full max-w-sm rounded-md bg-black"
          aria-label={label}
        />
      );
    case 'audio':
      return (
        <AudioPlayer
          src={src}
          download={fileUrl(att.id, true)}
          label={label}
          voice={c.voice === true}
        />
      );
    case 'document':
      return (
        <a
          href={fileUrl(att.id, true)}
          download={att.fileName ?? undefined}
          className="flex items-center gap-3 rounded-md bg-surface2/70 p-2.5 hover:bg-surface2"
        >
          <FileText className="size-8 shrink-0 text-muted" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium" dir="auto">
              {label}
            </span>
            <span className="block text-xs text-muted">
              {[
                att.mimeType?.split('/').pop()?.toUpperCase().slice(0, 12),
                formatSize(att.fileSize, locale),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </span>
          <Download className="size-5 shrink-0 text-muted" aria-label={t('download')} />
        </a>
      );
  }
}

const clock = (s: number) =>
  `${String(Math.floor(s / 60))}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * Voice notes and audio clips, played like WhatsApp: play/pause and a bar that can be dragged
 * with the mouse or a finger to rewind or skip ahead.
 */
function AudioPlayer({
  src,
  download,
  label,
  voice,
}: {
  src: string;
  download: string;
  label: string;
  voice: boolean;
}) {
  const t = useTranslations('inbox');
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [failed, setFailed] = useState(false);
  // While a finger or the mouse holds the bar, the bar follows it rather than the playback.
  const dragging = useRef(false);

  const learnDuration = (a: HTMLAudioElement) => {
    if (Number.isFinite(a.duration) && a.duration > 0) setDuration(a.duration);
  };

  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    // A file the browser cannot play reports through onError and turns into a download.
    if (a.paused) a.play().catch(() => undefined);
    else a.pause();
  };

  const seek = (v: number) => {
    setPosition(v);
    if (audio.current) audio.current.currentTime = v;
  };

  if (failed)
    return (
      <a
        href={download}
        className="flex min-w-60 items-center gap-2 rounded-md bg-surface2/70 p-2 hover:bg-surface2"
      >
        <Mic className="size-5 shrink-0 text-muted" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
        <Download className="size-5 shrink-0 text-muted" aria-label={t('download')} />
      </a>
    );

  return (
    <div className="flex min-w-60 items-center gap-2" role="group" aria-label={label}>
      <span
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-full',
          voice ? 'bg-primary text-primary-fg' : 'bg-surface2 text-muted',
        )}
        aria-hidden
      >
        <Mic className="size-4" />
      </span>
      <audio
        ref={audio}
        src={src}
        preload="metadata"
        aria-label={label}
        onLoadedMetadata={(e) => {
          learnDuration(e.currentTarget);
        }}
        onDurationChange={(e) => {
          learnDuration(e.currentTarget);
        }}
        onPlay={() => {
          setPlaying(true);
        }}
        onPause={() => {
          setPlaying(false);
        }}
        onEnded={() => {
          setPlaying(false);
          setPosition(0);
        }}
        onTimeUpdate={(e) => {
          if (!dragging.current) setPosition(e.currentTarget.currentTime);
          learnDuration(e.currentTarget);
        }}
        onError={() => {
          setFailed(true);
        }}
      />
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? t('pausePlayback') : t('playAudio')}
        className="flex size-9 shrink-0 items-center justify-center rounded-full text-link hover:bg-surface2"
      >
        {playing ? (
          <Pause className="size-5" aria-hidden />
        ) : (
          <Play className="size-5 rtl:-scale-x-100" aria-hidden />
        )}
      </button>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <input
          type="range"
          min={0}
          max={Math.max(duration, 0.1)}
          step={0.05}
          value={Math.min(position, duration || position)}
          disabled={duration === 0}
          aria-label={t('audioPosition')}
          aria-valuetext={`${clock(position)} / ${clock(duration)}`}
          className="h-5 w-full min-w-0 cursor-pointer touch-none accent-primary disabled:cursor-default"
          onPointerDown={() => {
            dragging.current = true;
          }}
          onPointerUp={() => {
            dragging.current = false;
          }}
          onPointerCancel={() => {
            dragging.current = false;
          }}
          onChange={(e) => {
            seek(Number(e.currentTarget.value));
          }}
        />
        <span className="text-xs tabular-nums text-muted">
          {clock(playing || position > 0 ? position : duration)}
        </span>
      </span>
    </div>
  );
}

function Photo({
  src,
  alt,
  download,
  sticker,
}: {
  src: string;
  alt: string;
  download: string;
  sticker: boolean;
}) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const [open, setOpen] = useState(false);
  return (
    <D.Root open={open} onOpenChange={setOpen}>
      <D.Trigger asChild>
        <button
          type="button"
          className="block overflow-hidden rounded-md"
          aria-label={t('openPhoto')}
        >
          {/* Same-origin, access-checked file; next/image cannot add cookies to its optimiser. */}
          <img
            src={src}
            alt={alt}
            loading="lazy"
            className={cn(
              'object-cover',
              sticker ? 'size-32 bg-transparent' : 'max-h-80 w-full max-w-sm bg-surface2',
            )}
          />
        </button>
      </D.Trigger>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-black/85" />
        <D.Content className="fixed inset-0 z-50 flex flex-col">
          <D.Title className="sr-only">{alt}</D.Title>
          <D.Description className="sr-only">{t('openPhoto')}</D.Description>
          <div className="flex justify-end gap-2 p-3">
            <a
              href={download}
              className="rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
              aria-label={t('download')}
            >
              <Download className="size-5" aria-hidden />
            </a>
            <D.Close
              className="rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
              aria-label={tc('close')}
            >
              <X className="size-5" aria-hidden />
            </D.Close>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center p-4">
            <img src={src} alt={alt} className="max-h-full max-w-full object-contain" />
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
