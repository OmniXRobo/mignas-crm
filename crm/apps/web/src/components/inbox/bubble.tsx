'use client';

import type { MessageContent, MessageStatusValue, MessageView } from '@flydesk/shared';
import {
  AlertCircle,
  Check,
  CheckCheck,
  ChevronDown,
  Clock,
  Contact,
  Copy,
  Download,
  Forward,
  MapPin,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Reply,
} from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useTranslations } from 'next-intl';
import { useDates } from '@/lib/format';
import { useToast } from '../toast';
import { cn } from '../ui/cn';
import { MediaView } from './attachments';
import { fileUrl } from './files';
import { CatalogBubble, OrderBubble, ProductsBubble } from './products';

/** Short text for a quoted message or a preview. */
export function useContentText() {
  const t = useTranslations('inbox');
  return (c: MessageContent): string => {
    switch (c.kind) {
      case 'text':
      case 'system':
        return c.body;
      case 'image':
      case 'video':
      case 'audio':
      case 'document':
      case 'sticker':
        return (
          c.caption ??
          c.fileName ??
          t(c.kind === 'audio' && c.voice ? 'kind_voice' : `kind_${c.kind}`)
        );
      case 'location':
        return c.name ?? t('kind_location');
      case 'contacts':
        return c.contacts.map((x) => x.name).join(', ');
      case 'reaction':
        return c.emoji;
      case 'reply':
        return c.title;
      case 'template':
        return c.body ?? c.name;
      case 'unsupported':
        return t('kind_unsupported');
      case 'call':
        return t(`call_${c.outcome}`);
      case 'products':
        return c.header ?? c.items[0]?.name ?? c.body ?? t('kind_products');
      case 'catalog':
        return c.body;
      case 'order':
        return c.text ?? t('kind_order');
    }
  };
}

/** Where a message came from when not the CRM (ADR 0034, 0035). */
const ORIGIN_LABEL = {
  business_app: 'fromPhone',
  history: 'fromPhoneHistory',
  export: 'fromExport',
} as const;

export function Ticks({ status }: { status: MessageStatusValue }) {
  const t = useTranslations('inbox');
  const label = t(`status_${status}`);
  switch (status) {
    case 'queued':
      return <Clock className="size-3.5" aria-label={label} />;
    case 'sent':
      return <Check className="size-4" aria-label={label} />;
    case 'delivered':
      return <CheckCheck className="size-4" aria-label={label} />;
    case 'read':
    case 'played':
      return <CheckCheck className="size-4 text-[var(--fd-tick)]" aria-label={label} />;
    case 'failed':
      return <AlertCircle className="size-4 text-danger" aria-label={label} />;
    case 'received':
      return null;
  }
}

export function Bubble({
  m,
  quoted,
  onReply,
  onForward,
  canReply,
  canForward,
  progress,
}: {
  m: MessageView;
  /** The message this one answers, if it is loaded. */
  quoted: MessageView | null;
  onReply: (m: MessageView) => void;
  onForward: (m: MessageView) => void;
  canReply: boolean;
  canForward: boolean;
  /** Upload progress (0–1) while a file is still on its way to the server. */
  progress?: number | undefined;
}) {
  const t = useTranslations('inbox');
  const dates = useDates();
  const text = useContentText();
  const out = m.direction === 'outbound';
  return (
    <div className={cn('group flex', out ? 'justify-end' : 'justify-start')}>
      <div className="relative max-w-[85%] sm:max-w-[70%]">
        <div
          className={cn(
            'rounded-lg px-2.5 pt-1.5 pb-1 text-sm shadow-sm',
            // Muted text (times, sender, captions) uses the outgoing bubble's own readable shade.
            out ? 'bg-bubble-out [--fd-muted:var(--fd-bubble-out-muted)]' : 'bg-bubble-in',
          )}
        >
          {out && m.sentBy ? (
            <p className="mb-0.5 text-xs font-medium text-muted">
              {m.sentBy.name}
              {m.origin ? ` · ${t(ORIGIN_LABEL[m.origin])}` : null}
            </p>
          ) : out && m.origin ? (
            <p className="mb-0.5 text-xs font-medium text-muted">{t(ORIGIN_LABEL[m.origin])}</p>
          ) : null}
          {m.replyToExternalId ? (
            <div className="mb-1 rounded border-s-4 border-primary bg-surface2/70 px-2 py-1 text-xs">
              {quoted ? (
                <>
                  <p className="font-medium text-link">
                    {quoted.direction === 'outbound' ? t('you') : t('customer')}
                  </p>
                  <p className="line-clamp-2" dir="auto">
                    {text(quoted.content)}
                  </p>
                </>
              ) : (
                <p className="text-muted">{t('quotedOlder')}</p>
              )}
            </div>
          ) : null}
          <Content m={m} />
          {progress !== undefined && progress < 1 ? (
            <div
              role="progressbar"
              aria-label={t('uploading')}
              aria-valuenow={Math.round(progress * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              className="mt-1 h-1 overflow-hidden rounded bg-surface2"
            >
              <div
                className="h-full bg-primary"
                style={{ width: `${String(Math.round(progress * 100))}%` }}
              />
            </div>
          ) : null}
          <span className="float-end ms-3 mt-1 flex items-center gap-1 text-[11px] leading-none text-muted">
            {dates.time(m.createdAt)}
            {out ? <Ticks status={m.status} /> : null}
          </span>
          <span className="clear-both block" />
        </div>
        {m.status === 'failed' ? (
          <p role="alert" className="mt-1 text-xs text-danger">
            {t('notDelivered')} {m.error ?? ''}
          </p>
        ) : null}
        {m.reactions.length ? (
          <div
            className={cn('-mt-1.5 flex gap-0.5', out ? 'justify-end pe-2' : 'justify-start ps-2')}
          >
            {m.reactions.map((r) => (
              <span
                key={r.direction}
                className="rounded-full border border-line bg-surface px-1.5 text-sm shadow-sm"
                aria-label={t(r.direction === 'inbound' ? 'reactedCustomer' : 'reactedUs', {
                  emoji: r.emoji,
                })}
              >
                {r.emoji}
              </span>
            ))}
          </div>
        ) : null}
        <MessageMenu
          m={m}
          out={out}
          canReply={canReply && Boolean(m.externalId)}
          canForward={canForward}
          onReply={onReply}
          onForward={onForward}
        />
      </div>
    </div>
  );
}

function Content({ m }: { m: MessageView }) {
  const t = useTranslations('inbox');
  const c = m.content;
  switch (c.kind) {
    case 'text':
      return (
        <p className="break-words whitespace-pre-wrap" dir="auto">
          {c.body}
        </p>
      );
    case 'image':
    case 'video':
    case 'audio':
    case 'document':
    case 'sticker':
      return (
        <div className="flex flex-col gap-1">
          <MediaView c={c} att={m.attachments[0]} />
          {c.kind !== 'audio' && c.caption ? (
            <p className="break-words whitespace-pre-wrap" dir="auto">
              {c.caption}
            </p>
          ) : null}
        </div>
      );
    case 'products':
      return <ProductsBubble c={c} />;
    case 'catalog':
      return <CatalogBubble c={c} />;
    case 'order':
      return <OrderBubble c={c} />;
    case 'location':
      return (
        <a
          className="flex items-start gap-2 text-link underline"
          href={`https://www.openstreetmap.org/?mlat=${String(c.latitude)}&mlon=${String(c.longitude)}#map=16/${String(c.latitude)}/${String(c.longitude)}`}
          target="_blank"
          rel="noreferrer noopener"
        >
          <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span dir="auto">
            {c.name ?? t('kind_location')}
            {c.address ? <span className="block text-xs">{c.address}</span> : null}
          </span>
        </a>
      );
    case 'contacts':
      return (
        <ul className="flex flex-col gap-1">
          {c.contacts.map((x, i) => (
            <li key={i} className="flex items-start gap-2">
              <Contact className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
              <span>
                <span className="block font-medium" dir="auto">
                  {x.name}
                </span>
                {x.phones.map((p) => (
                  <bdi key={p} dir="ltr" className="block text-xs">
                    {p}
                  </bdi>
                ))}
              </span>
            </li>
          ))}
        </ul>
      );
    case 'reply':
      return (
        <p className="italic" dir="auto">
          {t('tapped', { title: c.title })}
        </p>
      );
    case 'template':
      return (
        <div>
          <p className="text-xs text-muted">{t('template', { name: c.name })}</p>
          {c.header ? (
            <p className="font-semibold break-words" dir="auto">
              {c.header}
            </p>
          ) : null}
          {c.body ? (
            <p className="break-words whitespace-pre-wrap" dir="auto">
              {c.body}
            </p>
          ) : null}
          {c.footer ? (
            <p className="mt-1 text-xs text-muted" dir="auto">
              {c.footer}
            </p>
          ) : null}
          {c.buttons?.length ? (
            <div className="mt-2 flex flex-col gap-1 border-t border-line pt-2">
              {c.buttons.map((b, i) => (
                <span
                  key={`${String(i)}-${b}`}
                  className="text-center text-sm text-link"
                  dir="auto"
                >
                  {b}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      );
    case 'system':
      return <p className="text-muted italic">{c.body}</p>;
    case 'reaction':
      return <p>{c.emoji}</p>;
    case 'unsupported':
      return (
        <p className="text-muted italic">
          {c.providerType === 'media_placeholder'
            ? t('kind_media_placeholder')
            : c.providerType === 'media_omitted'
              ? t('kind_media_omitted')
              : t('kind_unsupported')}
        </p>
      );
    case 'call': {
      const Icon =
        c.outcome === 'completed'
          ? c.direction === 'inbound'
            ? PhoneIncoming
            : PhoneOutgoing
          : PhoneMissed;
      return (
        <p className="flex items-center gap-2">
          <Icon
            className={cn(
              'size-4 shrink-0',
              c.outcome === 'completed' ? 'text-link' : 'text-danger',
            )}
            aria-hidden
          />
          <span>
            {t(`call_${c.outcome}`)}
            {c.durationSec ? (
              <span className="ms-1 text-muted">· {formatDuration(c.durationSec)}</span>
            ) : null}
          </span>
        </p>
      );
    }
  }
}

/** 75 → "1:15", 3725 → "1:02:05". */
export function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${String(h)}:${String(m).padStart(2, '0')}:${s}` : `${String(m)}:${s}`;
}

function MessageMenu({
  m,
  out,
  canReply,
  canForward,
  onReply,
  onForward,
}: {
  m: MessageView;
  out: boolean;
  canReply: boolean;
  canForward: boolean;
  onReply: (m: MessageView) => void;
  onForward: (m: MessageView) => void;
}) {
  const t = useTranslations('inbox');
  const toast = useToast();
  const c = m.content;
  const att = m.attachments[0];
  const forwardable =
    canForward &&
    (c.kind === 'text' ||
      c.kind === 'location' ||
      ((c.kind === 'image' || c.kind === 'video' || c.kind === 'audio' || c.kind === 'document') &&
        att?.status === 'stored'));
  const copyable =
    c.kind === 'text' || (c.kind !== 'audio' && 'caption' in c && Boolean(c.caption));
  const downloadable = att?.status === 'stored';
  if (!canReply && !forwardable && !copyable && !downloadable) return null;
  const item =
    'flex cursor-pointer items-center gap-2 rounded px-3 py-2 text-sm outline-none data-[highlighted]:bg-surface2';
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={t('messageMenu')}
        className={cn(
          'absolute top-1 rounded-full bg-surface p-1 text-muted opacity-0 shadow group-hover:opacity-100 focus:opacity-100 data-[state=open]:opacity-100',
          out ? '-start-8' : '-end-8',
        )}
      >
        <ChevronDown className="size-4" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={out ? 'end' : 'start'}
          className="z-50 min-w-40 rounded-lg border border-line bg-surface p-1 shadow-lg"
        >
          {canReply ? (
            <DropdownMenu.Item
              className={item}
              onSelect={() => {
                onReply(m);
              }}
            >
              <Reply className="size-4 rtl:-scale-x-100" aria-hidden />
              {t('reply')}
            </DropdownMenu.Item>
          ) : null}
          {forwardable ? (
            <DropdownMenu.Item
              className={item}
              onSelect={() => {
                onForward(m);
              }}
            >
              <Forward className="size-4 rtl:-scale-x-100" aria-hidden />
              {t('forward')}
            </DropdownMenu.Item>
          ) : null}
          {copyable ? (
            <DropdownMenu.Item
              className={item}
              onSelect={() => {
                const value = c.kind === 'text' ? c.body : 'caption' in c ? (c.caption ?? '') : '';
                void navigator.clipboard.writeText(value).then(() => {
                  toast(t('copied'));
                });
              }}
            >
              <Copy className="size-4" aria-hidden />
              {t('copy')}
            </DropdownMenu.Item>
          ) : null}
          {downloadable ? (
            <DropdownMenu.Item className={item} asChild>
              <a href={fileUrl(att.id, true)} download={att.fileName ?? undefined}>
                <Download className="size-4" aria-hidden />
                {t('download')}
              </a>
            </DropdownMenu.Item>
          ) : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
