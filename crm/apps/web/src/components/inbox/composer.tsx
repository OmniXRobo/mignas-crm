'use client';

import type { ConversationDetail, MessageView } from '@flydesk/shared';
import {
  Contact,
  FileText,
  Headphones,
  LayoutTemplate,
  Image as ImageIcon,
  MapPin,
  Mic,
  Paperclip,
  Pause,
  Play,
  Send,
  ShoppingBag,
  Smartphone,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { DropdownMenu } from 'radix-ui';
import { api } from '@/lib/api';
import { ProblemNote } from '../ui/problem';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { useContentText } from './bubble';
import { ACCEPT, checkFile, formatSize, mimeOf, prepareImage } from './files';
import { ContactCardDialog } from './contact-card-dialog';
import { LocationDialog } from './location-dialog';
import { ProductsDialog } from './products';
import {
  fillQuickReply,
  matchQuickReplies,
  QuickRepliesDialog,
  QuickReplyPopup,
  useQuickReplies,
} from './quick-replies';
import { useTypingPing } from './hooks';
import { type PendingSink, useSender } from './sender';
import { TemplateDialog } from './templates';

/** Longest voice note, as in WhatsApp. */
const MAX_RECORDING_S = 15 * 60;

export function Composer({
  c,
  replyTo,
  clearReply,
  sink,
  dropped,
  clearDropped,
}: {
  c: ConversationDetail;
  replyTo: MessageView | null;
  clearReply: () => void;
  sink: PendingSink;
  /** Files dropped or pasted on the chat, waiting for their preview. */
  dropped: File[];
  clearDropped: () => void;
}) {
  const t = useTranslations('inbox');
  const text = useContentText();
  const { sendText, sendFile, sendLocation, sendContact, sendTemplate, sendProducts } = useSender(
    c,
    sink,
  );
  const ping = useTypingPing(c.id);
  const [body, setBody] = useState('');
  const [staged, setStaged] = useState<File[]>([]);
  const [dialog, setDialog] = useState<
    'location' | 'contact' | 'quick' | 'template' | 'products' | null
  >(null);
  const [recording, setRecording] = useState(false);
  const [qrIndex, setQrIndex] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const pickers = {
    media: useRef<HTMLInputElement>(null),
    document: useRef<HTMLInputElement>(null),
    audio: useRef<HTMLInputElement>(null),
  };
  const quick = useQuickReplies();
  const showQuick = body.startsWith('/') && !body.includes('\n') && !body.includes(' ');
  const matches = useMemo(
    () => (showQuick && quick.data ? matchQuickReplies(quick.data, body) : []),
    [showQuick, quick.data, body],
  );

  useEffect(() => {
    if (replyTo) input.current?.focus();
  }, [replyTo]);
  // Ready to type when a chat opens and after a voice note, like WhatsApp Desktop. Only with a
  // mouse or trackpad: on phones focusing would pop the keyboard over the chat.
  useEffect(() => {
    if (!recording && window.matchMedia('(pointer: fine)').matches)
      input.current?.focus({ preventScroll: true });
  }, [c.id, recording]);
  useEffect(() => {
    if (dropped.length) {
      setStaged((xs) => [...xs, ...dropped]);
      clearDropped();
    }
  }, [dropped, clearDropped]);
  useEffect(() => {
    setQrIndex(0);
  }, [body]);

  if (c.replyBlockedReason)
    return (
      <div className="shrink-0 border-t border-line bg-surface2 px-4 py-3 text-center text-sm text-muted">
        {t(`blocked_${c.replyBlockedReason}`)}
      </div>
    );

  const submit = () => {
    const v = body.trim();
    if (!v) return;
    const quoted = replyTo;
    setBody('');
    clearReply();
    // The send button turns into the mic button once the box is empty, taking the focus with it;
    // keep the cursor in the box so the next message can be typed straight away.
    input.current?.focus();
    void sendText(v, quoted).then((ok) => {
      if (!ok) setBody((cur) => cur || v);
    });
  };

  const pickQuick = (i: number) => {
    const r = matches[i];
    if (!r) return;
    setBody(fillQuickReply(r.body, c.contact.displayName));
    input.current?.focus();
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (showQuick && matches.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setQrIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pickQuick(qrIndex);
        return;
      }
    }
    if (e.key === 'Escape' && showQuick) {
      setBody('');
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const onPicked = (files: FileList | null) => {
    if (files?.length) setStaged((xs) => [...xs, ...Array.from(files)]);
  };

  const item =
    'flex cursor-pointer items-center gap-3 rounded px-3 py-2 text-sm outline-none data-[highlighted]:bg-surface2';

  return (
    <div className="relative shrink-0 border-t border-line bg-surface2 px-2 py-2 sm:px-3">
      {c.windowOpen ? null : c.qr ? (
        // No templates here (ADR 0073): the message waits its turn instead.
        <p className="mb-2 text-center text-xs text-muted">{t('qrColdNote')}</p>
      ) : (
        // More than 24 hours since the customer wrote. The CRM still sends (ADR 0055); Meta
        // decides, and usually only accepts a template now.
        <div className="mb-2 flex flex-col items-center gap-2 text-center text-xs text-muted sm:flex-row sm:justify-center">
          <span>{t('windowClosedNote')}</span>
          <Button
            variant="secondary"
            onClick={() => {
              setDialog('template');
            }}
          >
            <LayoutTemplate className="size-4" aria-hidden />
            {t('sendTemplate')}
          </Button>
        </div>
      )}
      {showQuick ? (
        <QuickReplyPopup
          items={matches}
          active={qrIndex}
          onPick={(r) => {
            setBody(fillQuickReply(r.body, c.contact.displayName));
            input.current?.focus();
          }}
          onManage={() => {
            setDialog('quick');
          }}
        />
      ) : null}
      {replyTo ? (
        <div className="mb-2 flex items-start gap-2 rounded-lg border-s-4 border-primary bg-surface px-3 py-2 text-sm">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-link">
              {t('replyingTo', {
                who: replyTo.direction === 'outbound' ? t('you') : c.contact.displayName,
              })}
            </p>
            <p className="truncate" dir="auto">
              {text(replyTo.content)}
            </p>
          </div>
          <button
            type="button"
            onClick={clearReply}
            className="rounded p-1 text-muted hover:bg-surface2"
            aria-label={t('cancelReply')}
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
      ) : null}

      {recording ? (
        <Recorder
          onCancel={() => {
            setRecording(false);
          }}
          onDone={(file) => {
            setRecording(false);
            void sendFile(file, { voice: true, replyTo });
            clearReply();
          }}
        />
      ) : (
        <form
          className="flex items-end gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <DropdownMenu.Root>
            <DropdownMenu.Trigger
              aria-label={t('attach')}
              className="flex size-10 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface"
            >
              <Paperclip className="size-5" aria-hidden />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                side="top"
                align="start"
                className="z-50 min-w-52 rounded-lg border border-line bg-surface p-1 shadow-lg"
              >
                <DropdownMenu.Item className={item} onSelect={() => pickers.media.current?.click()}>
                  <ImageIcon className="size-4 text-link" aria-hidden />
                  {t('attachMedia')}
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className={item}
                  onSelect={() => pickers.document.current?.click()}
                >
                  <FileText className="size-4 text-link" aria-hidden />
                  {t('attachDocument')}
                </DropdownMenu.Item>
                <DropdownMenu.Item className={item} onSelect={() => pickers.audio.current?.click()}>
                  <Headphones className="size-4 text-link" aria-hidden />
                  {t('attachAudio')}
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className={item}
                  onSelect={() => {
                    setDialog('location');
                  }}
                >
                  <MapPin className="size-4 text-link" aria-hidden />
                  {t('attachLocation')}
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className={item}
                  onSelect={() => {
                    setDialog('contact');
                  }}
                >
                  <Contact className="size-4 text-link" aria-hidden />
                  {t('attachContact')}
                </DropdownMenu.Item>
                {c.qr ? null : (
                  <DropdownMenu.Item
                    className={item}
                    onSelect={() => {
                      setDialog('products');
                    }}
                  >
                    <ShoppingBag className="size-4 text-link" aria-hidden />
                    {t('attachProducts')}
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item
                  className={item}
                  onSelect={() => {
                    setDialog('quick');
                  }}
                >
                  <Zap className="size-4 text-link" aria-hidden />
                  {t('quickReplies')}
                </DropdownMenu.Item>
                {c.qr ? null : (
                  <DropdownMenu.Item
                    className={item}
                    onSelect={() => {
                      setDialog('template');
                    }}
                  >
                    <LayoutTemplate className="size-4 text-link" aria-hidden />
                    {t('templates')}
                  </DropdownMenu.Item>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          {(['media', 'document', 'audio'] as const).map((k) => (
            <input
              key={k}
              ref={pickers[k]}
              type="file"
              multiple={k !== 'audio'}
              accept={ACCEPT[k]}
              className="hidden"
              aria-hidden
              tabIndex={-1}
              onChange={(e) => {
                onPicked(e.target.files);
                e.target.value = '';
              }}
            />
          ))}
          <label htmlFor="composer" className="sr-only">
            {t('typeMessage')}
          </label>
          <textarea
            id="composer"
            ref={input}
            rows={1}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              if (e.target.value.trim()) ping();
            }}
            onKeyDown={onKey}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length) {
                e.preventDefault();
                setStaged((xs) => [...xs, ...files]);
              }
            }}
            maxLength={4096}
            dir="auto"
            placeholder={t('typeMessageHint')}
            aria-autocomplete="list"
            aria-controls={showQuick ? 'quick-replies' : undefined}
            aria-activedescendant={
              showQuick && matches[qrIndex] ? `qr-${matches[qrIndex].id}` : undefined
            }
            className="max-h-40 min-h-10 flex-1 resize-none rounded-lg border border-line bg-surface px-3 py-2 text-sm [field-sizing:content] placeholder:text-muted focus:border-primary focus:outline-none"
          />
          {body.trim() ? (
            <button
              type="submit"
              aria-label={t('send')}
              onMouseDown={(e) => {
                e.preventDefault();
              }}
              className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-fg hover:brightness-90"
            >
              <Send className="size-5 rtl:-scale-x-100" aria-hidden />
            </button>
          ) : (
            <button
              type="button"
              aria-label={t('recordVoice')}
              onClick={() => {
                setRecording(true);
              }}
              className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-fg hover:brightness-90"
            >
              <Mic className="size-5" aria-hidden />
            </button>
          )}
        </form>
      )}

      {staged.length ? (
        <StagedFiles
          files={staged}
          onRemove={(i) => {
            setStaged((xs) => xs.filter((_, j) => j !== i));
          }}
          onCancel={() => {
            setStaged([]);
          }}
          onSend={(items) => {
            setStaged([]);
            const quoted = replyTo;
            clearReply();
            void (async () => {
              for (const [i, it] of items.entries())
                await sendFile(it.file, {
                  ...(it.caption ? { caption: it.caption } : {}),
                  replyTo: i === 0 ? quoted : null,
                });
            })();
          }}
        />
      ) : null}
      {dialog === 'products' ? (
        <ProductsDialog
          c={c}
          onSend={(p) => void sendProducts(p)}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === 'contact' ? (
        <ContactCardDialog
          onSend={(card) => void sendContact(card)}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === 'location' ? (
        <LocationDialog
          onSend={(p) => void sendLocation(p)}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === 'template' ? (
        <TemplateDialog
          c={c}
          onSend={(s) => void sendTemplate(s)}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === 'quick' ? (
        <QuickRepliesDialog
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
    </div>
  );
}

/** Preview before sending files, with a caption each (WhatsApp's "add a caption"). */
function StagedFiles({
  files,
  onRemove,
  onCancel,
  onSend,
}: {
  files: File[];
  onRemove: (i: number) => void;
  onCancel: () => void;
  onSend: (items: { file: File; caption: string }[]) => void;
}) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const locale = useLocale();
  const [captions, setCaptions] = useState<string[]>([]);
  const [prepared, setPrepared] = useState<(File | null)[]>([]);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let live = true;
    setBusy(true);
    void Promise.all(
      files.map((f) => (mimeOf(f).startsWith('image/') ? prepareImage(f) : Promise.resolve(f))),
    ).then((out) => {
      if (!live) return;
      setPrepared(out);
      setBusy(false);
    });
    return () => {
      live = false;
    };
  }, [files]);

  const previews = useMemo(
    () =>
      prepared.map((f) => (f && mimeOf(f).startsWith('image/') ? URL.createObjectURL(f) : null)),
    [prepared],
  );
  useEffect(
    () => () => {
      for (const p of previews) if (p) URL.revokeObjectURL(p);
    },
    [previews],
  );

  const checks = prepared.map((f) => (f ? checkFile(f) : null));
  const blocked = checks.some((ch) => ch && !ch.ok);

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onCancel();
      }}
      title={t('sendFiles', { count: files.length })}
    >
      <div className="flex flex-col gap-3">
        <ul className="flex max-h-[60dvh] flex-col gap-3 overflow-y-auto">
          {files.map((orig, i) => {
            const f = prepared[i] ?? orig;
            const ch = checks[i];
            const preview = previews[i];
            const kind = ch?.ok ? ch.kind : null;
            return (
              <li
                key={`${orig.name}-${String(i)}`}
                className="flex gap-3 rounded-lg border border-line p-2"
              >
                {preview ? (
                  <img src={preview} alt="" className="size-20 shrink-0 rounded object-cover" />
                ) : (
                  <span className="flex size-20 shrink-0 items-center justify-center rounded bg-surface2">
                    <FileText className="size-8 text-muted" aria-hidden />
                  </span>
                )}
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex items-start gap-2">
                    <p className="min-w-0 flex-1 truncate text-sm font-medium" dir="auto">
                      {f.name}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        onRemove(i);
                      }}
                      className="rounded p-1 text-muted hover:bg-surface2"
                      aria-label={t('removeFile', { name: f.name })}
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  </div>
                  <p className="text-xs text-muted">{formatSize(f.size, locale)}</p>
                  {ch && !ch.ok ? (
                    <p role="alert" className="text-xs text-danger">
                      {ch.reason === 'size'
                        ? t('fileTooBig', { max: formatSize(ch.maxBytes ?? 0, locale) })
                        : t('fileTypeRefused')}
                    </p>
                  ) : kind && kind !== 'audio' ? (
                    <input
                      type="text"
                      value={captions[i] ?? ''}
                      maxLength={1024}
                      dir="auto"
                      onChange={(e) => {
                        const v = e.target.value;
                        setCaptions((xs) => {
                          const n = [...xs];
                          n[i] = v;
                          return n;
                        });
                      }}
                      aria-label={t('captionFor', { name: f.name })}
                      placeholder={t('addCaption')}
                      className="h-9 rounded-lg border border-line bg-surface px-3 text-sm placeholder:text-muted focus:border-primary focus:outline-none"
                    />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>
            {tc('cancel')}
          </Button>
          <Button
            busy={busy}
            disabled={blocked || files.length === 0}
            onClick={() => {
              onSend(
                files.map((f, i) => ({
                  file: prepared[i] ?? f,
                  caption: captions[i]?.trim() ?? '',
                })),
              );
            }}
          >
            <Send className="size-4 rtl:-scale-x-100" aria-hidden />
            {t('send')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function pickRecorderType(): string {
  for (const type of ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'])
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) return type;
  return '';
}

/**
 * Records a voice note with the microphone; the server turns it into a WhatsApp voice message.
 * Like WhatsApp: pause and resume, listen back while paused (drag the bar to any point), delete,
 * or send. Only the time spent recording counts towards the length.
 */
function Recorder({ onCancel, onDone }: { onCancel: () => void; onDone: (f: File) => void }) {
  const t = useTranslations('inbox');
  const toast = useToast();
  const [seconds, setSeconds] = useState(0);
  const [phase, setPhase] = useState<'starting' | 'recording' | 'paused'>('starting');
  const [preview, setPreview] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const keep = useRef(false);
  const stream = useRef<MediaStream | null>(null);
  const mime = useRef('');
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    let live = true;
    const type = pickRecorderType();
    if (!type || !('mediaDevices' in navigator)) {
      toast(t('micUnsupported'), 'danger');
      onCancel();
      return;
    }
    mime.current = type;
    navigator.mediaDevices
      .getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
      .then((s) => {
        if (!live) {
          for (const tr of s.getTracks()) tr.stop();
          return;
        }
        stream.current = s;
        const r = new MediaRecorder(s, { mimeType: type });
        r.ondataavailable = (e) => {
          if (e.data.size) chunks.current.push(e.data);
        };
        r.onstop = () => {
          for (const tr of s.getTracks()) tr.stop();
          if (!keep.current) return;
          const blob = new Blob(chunks.current, { type });
          const ext = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'm4a' : 'webm';
          onDone(new File([blob], `voice-message.${ext}`, { type }));
        };
        r.start(1000);
        rec.current = r;
        setPhase('recording');
      })
      .catch(() => {
        toast(t('micDenied'), 'danger');
        onCancel();
      });
    return () => {
      live = false;
      keep.current = false;
      if (rec.current && rec.current.state !== 'inactive') rec.current.stop();
      for (const tr of stream.current?.getTracks() ?? []) tr.stop();
    };
    // Starts once per recording.
  }, []);

  useEffect(() => {
    if (phase !== 'recording') return;
    const h = setInterval(() => {
      setSeconds((s) => s + 1);
    }, 1000);
    return () => {
      clearInterval(h);
    };
  }, [phase]);

  // The listen-back copy is rebuilt at every pause, so it always holds everything so far.
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  const stop = (send: boolean) => {
    keep.current = send;
    audio.current?.pause();
    if (rec.current && rec.current.state !== 'inactive') rec.current.stop();
    if (!send) onCancel();
  };

  const pause = () => {
    const r = rec.current;
    if (r?.state !== 'recording') return;
    r.pause();
    setPhase('paused');
    // Collect what was recorded since the last chunk, then offer it for listening back.
    const done = () => {
      setPreview(URL.createObjectURL(new Blob(chunks.current, { type: mime.current })));
      setPosition(0);
    };
    r.addEventListener('dataavailable', done, { once: true });
    r.requestData();
  };

  const resume = () => {
    audio.current?.pause();
    setPlaying(false);
    setPreview(null);
    rec.current?.resume();
    setPhase('recording');
  };

  const togglePlay = () => {
    const a = audio.current;
    if (!a) return;
    if (a.paused) void a.play();
    else a.pause();
  };

  useEffect(() => {
    if (seconds >= MAX_RECORDING_S) stop(true);
  }, [seconds]);

  const clock = (s: number) =>
    `${String(Math.floor(s / 60))}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  return (
    <div className="flex items-center gap-2" role="group" aria-label={t('recording')}>
      <button
        type="button"
        onClick={() => {
          stop(false);
        }}
        aria-label={t('discardRecording')}
        className="flex size-10 shrink-0 items-center justify-center rounded-full text-danger hover:bg-surface"
      >
        <Trash2 className="size-5" aria-hidden />
      </button>
      {phase === 'paused' && preview ? (
        <span className="flex min-w-0 flex-1 items-center gap-2 rounded-full bg-surface px-2 py-1 text-sm">
          <audio
            ref={audio}
            src={preview}
            preload="auto"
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
              setPosition(e.currentTarget.currentTime);
            }}
          />
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? t('pausePlayback') : t('playRecording')}
            className="flex size-8 shrink-0 items-center justify-center rounded-full text-link hover:bg-surface2"
          >
            {playing ? (
              <Pause className="size-4" aria-hidden />
            ) : (
              <Play className="size-4 rtl:-scale-x-100" aria-hidden />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={Math.max(seconds, 1)}
            step={0.1}
            value={Math.min(position, seconds)}
            aria-label={t('seekRecording')}
            className="h-1 min-w-0 flex-1 cursor-pointer accent-primary"
            onChange={(e) => {
              const v = Number(e.currentTarget.value);
              setPosition(v);
              if (audio.current) audio.current.currentTime = v;
            }}
          />
          <span className="tabular-nums text-muted">
            {clock(playing || position > 0 ? position : seconds)}
          </span>
        </span>
      ) : (
        <span className="flex flex-1 items-center gap-2 text-sm">
          <span
            className={cn(
              'size-2.5 rounded-full bg-danger',
              phase === 'recording' && 'animate-pulse',
            )}
            aria-hidden
          />
          <span aria-live="off" className="tabular-nums">
            {clock(seconds)}
          </span>
          <span className="text-muted">
            {phase === 'starting'
              ? t('micStarting')
              : phase === 'paused'
                ? t('recordingPaused')
                : t('recording')}
          </span>
        </span>
      )}
      {phase !== 'starting' ? (
        <button
          type="button"
          onClick={phase === 'recording' ? pause : resume}
          aria-label={phase === 'recording' ? t('pauseRecording') : t('resumeRecording')}
          className="flex size-10 shrink-0 items-center justify-center rounded-full text-danger hover:bg-surface"
        >
          {phase === 'recording' ? (
            <Pause className="size-5" aria-hidden />
          ) : (
            <Mic className="size-5" aria-hidden />
          )}
        </button>
      ) : null}
      <button
        type="button"
        disabled={phase === 'starting'}
        onClick={() => {
          stop(true);
        }}
        aria-label={t('sendRecording')}
        className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-fg hover:brightness-90 disabled:opacity-60"
      >
        {phase === 'starting' ? (
          <Square className="size-4" aria-hidden />
        ) : (
          <Send className="size-5 rtl:-scale-x-100" aria-hidden />
        )}
      </button>
    </div>
  );
}

/**
 * Note above the composer on a consultant's WhatsApp Business app chat (ADR 0034, 0053): replies
 * go out on that number, and the chat can also be carried on on the main number.
 */
export function PhoneAppNote({ c }: { c: ConversationDetail }) {
  const t = useTranslations('inbox');
  const router = useRouter();
  const move = useMutation({
    mutationFn: () =>
      api<{ conversationId: string }>(`/inbox/conversations/${c.id}/continue-on-main`, {
        method: 'POST',
      }),
    onSuccess: (r) => {
      router.push(`/inbox?c=${r.conversationId}`);
    },
  });
  return (
    <div className="flex shrink-0 flex-col items-center gap-2 border-t border-line bg-surface2 px-4 py-2 text-center text-xs text-muted sm:flex-row sm:justify-center">
      <p className="flex items-center gap-1.5">
        <Smartphone className="size-4 shrink-0" aria-hidden />
        {t(c.qr ? 'qrNote' : 'businessAppNote')}
      </p>
      {c.handover ? (
        <Button
          variant="ghost"
          busy={move.isPending}
          onClick={() => {
            move.mutate();
          }}
        >
          {t('continueOnMain', { number: c.handover.channelName })}
        </Button>
      ) : null}
      <ProblemNote error={move.error} />
    </div>
  );
}
