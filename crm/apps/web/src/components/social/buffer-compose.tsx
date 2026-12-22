'use client';

import {
  BUFFER_MODES,
  type BufferMode,
  type SocialLibraryOptions,
  X_MAX_WEIGHT,
  X_THREAD_MAX,
  xThread,
  xWeightedLength,
} from '@flydesk/shared';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '../ui/button';
import { Field, Select } from '../ui/field';
import { cn } from '../ui/cn';

/** X's weighted count for one post, red past 280. */
function Count({ text }: { text: string }) {
  const n = xWeightedLength(text);
  return (
    <span
      className={cn('text-xs tabular-nums', n > X_MAX_WEIGHT ? 'text-danger' : 'text-muted')}
      dir="ltr"
    >
      {n}/{X_MAX_WEIGHT}
    </span>
  );
}

/**
 * The composer's Buffer options (ADR 0070, 0071), shown when an account that publishes through
 * Buffer is chosen: how Buffer places the post (at the chosen time, in the account's queue or
 * next in line); for X the thread's later posts, each counted the way X counts; for Pinterest
 * the board.
 */
export function BufferOptions({
  caption,
  accounts,
  boardId,
  onBoard,
  mode,
  onMode,
  thread,
  onThread,
}: {
  caption: string;
  /** The chosen accounts that publish through Buffer. */
  accounts: SocialLibraryOptions['accounts'];
  boardId: string;
  onBoard: (id: string) => void;
  mode: BufferMode;
  onMode: (m: BufferMode) => void;
  thread: string[];
  onThread: (t: string[]) => void;
}) {
  const t = useTranslations('socialBuffer.compose');
  const toX = accounts.some((a) => a.platform === 'x');
  const short = accounts.some((a) => a.platform === 'tiktok' || a.platform === 'pinterest');
  const pins = accounts.filter((a) => a.platform === 'pinterest');
  const set = (i: number, v: string) => {
    onThread(thread.map((x, j) => (j === i ? v : x)));
  };
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface2 p-3">
      <div>
        <h3 className="text-sm font-medium">{t('title')}</h3>
        <p className="text-xs text-muted">{t('help')}</p>
      </div>
      <Field label={t('mode')} hint={t(`modeHint.${mode}`)}>
        {(p) => (
          <Select
            {...p}
            value={mode}
            onChange={(e) => {
              onMode(e.target.value as BufferMode);
            }}
          >
            {BUFFER_MODES.map((m) => (
              <option key={m} value={m}>
                {t(`modes.${m}`)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {pins.length ? (
        <Field
          label={t('board')}
          hint={pins.some((a) => !a.defaultBoardId) ? t('boardMissing') : t('boardHint')}
        >
          {(p) => (
            <Select
              {...p}
              value={boardId}
              onChange={(e) => {
                onBoard(e.target.value);
              }}
            >
              <option value="">{t('boardDefault')}</option>
              {pins.flatMap((a) =>
                a.boards.map((b) => (
                  <option key={`${a.id}-${b.id}`} value={b.id}>
                    {pins.length > 1 ? `${a.name}: ${b.name}` : b.name}
                  </option>
                )),
              )}
            </Select>
          )}
        </Field>
      ) : null}
      {short ? <p className="text-xs text-muted">{t('shortened')}</p> : null}
      {toX ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-medium">{t('first')}</span>
            <Count text={caption} />
          </div>
          {thread.length === 0 && xWeightedLength(caption) > X_MAX_WEIGHT ? (
            <p className="text-xs text-muted" role="status">
              {t('autoThread', { n: xThread(caption).length })}
            </p>
          ) : null}
          {thread.map((x, i) => (
            <div key={i} className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={`thread-${String(i)}`} className="text-sm font-medium">
                  {t('post', { n: i + 2 })}
                </label>
                <div className="flex items-center gap-2">
                  <Count text={x} />
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t('remove', { n: i + 2 })}
                    onClick={() => {
                      onThread(thread.filter((_, j) => j !== i));
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
              </div>
              <textarea
                id={`thread-${String(i)}`}
                rows={3}
                dir="auto"
                value={x}
                onChange={(e) => {
                  set(i, e.target.value);
                }}
                className="w-full rounded-lg border border-line bg-surface p-3 text-sm"
              />
            </div>
          ))}
          <div>
            <Button
              variant="secondary"
              size="sm"
              disabled={thread.length >= X_THREAD_MAX - 1}
              onClick={() => {
                onThread([...thread, '']);
              }}
            >
              <Plus className="size-4" aria-hidden />
              {t('add')}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
