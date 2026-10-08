'use client';

import type { AttachmentView, MessageContent } from '@flydesk/shared';
import { Dialog as D } from 'radix-ui';
import { Download, FileText, Image as ImageIcon, Loader2, Mic, Video, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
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
        <div className="flex min-w-60 items-center gap-2">
          <span
            className={cn(
              'flex size-9 shrink-0 items-center justify-center rounded-full',
              c.voice ? 'bg-primary text-primary-fg' : 'bg-surface2 text-muted',
            )}
            aria-hidden
          >
            <Mic className="size-4" />
          </span>
          <audio
            controls
            preload="metadata"
            src={src}
            className="h-10 w-full min-w-0"
            aria-label={label}
          />
        </div>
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
