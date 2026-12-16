'use client';

import {
  DEAL_SIDES,
  type DealSide,
  type DealView,
  type MoneyTotal,
  type PipelineStage,
} from '@flydesk/shared';
import { useMutation } from '@tanstack/react-query';
import { CircleDashed, Handshake, Trophy, XCircle } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useRefreshInbox } from '../inbox/hooks';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';

/** Stage colours, readable on light and dark surfaces (same family as the label colours). */
export const STAGE_SWATCH: Record<PipelineStage, string> = {
  open: '#2F80ED',
  signed: '#8E4EC6',
  won: '#25A244',
  lost: '#E5484D',
};

export const STAGE_ICON = {
  open: CircleDashed,
  signed: Handshake,
  won: Trophy,
  lost: XCircle,
} as const;

/** The stage a status belongs to: "Working", "Signed", "Deal closed" or "Lost". */
export function StageBadge({ stage, small }: { stage: PipelineStage; small?: boolean }) {
  const t = useTranslations('pipeline');
  const Icon = STAGE_ICON[stage];
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full font-medium',
        small ? 'px-1.5 py-px text-[0.6875rem]' : 'px-2 py-0.5 text-xs',
      )}
      style={{ backgroundColor: `${STAGE_SWATCH[stage]}22`, color: 'var(--fd-text)' }}
    >
      <Icon className="size-3" style={{ color: STAGE_SWATCH[stage] }} aria-hidden />
      {t(`stage_${stage}`)}
    </span>
  );
}

/** Digits after the decimal point for a currency (2 for AED, 0 for JPY). */
function fractionDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** Money in the user's language: whole amounts without decimals, compact when asked. */
export function useMoney() {
  const locale = useLocale();
  const format = (minor: number, currency: string, compact = false) => {
    const major = minor / 10 ** fractionDigits(currency);
    try {
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        notation: compact ? 'compact' : 'standard',
        maximumFractionDigits: compact ? 1 : Number.isInteger(major) ? 0 : 2,
      }).format(major);
    } catch {
      return `${currency} ${String(major)}`;
    }
  };
  return {
    format,
    /** Several currencies side by side; a dash for none. */
    totals: (list: MoneyTotal[], compact = false) =>
      list.length ? list.map((m) => format(m.minor, m.currency, compact)).join(' · ') : '—',
  };
}

/** "1,250,000.50" → minor units; null for empty, NaN for something that is not an amount. */
export function toMinor(text: string, currency: string): number | null {
  const clean = text.replace(/[\s,]/g, '');
  if (!clean) return null;
  if (!/^\d+(\.\d+)?$/.test(clean)) return Number.NaN;
  const digits = fractionDigits(currency);
  return Math.round(Number(clean) * 10 ** digits);
}

export function fromMinor(minor: number | null, currency: string): string {
  if (minor === null) return '';
  const digits = fractionDigits(currency);
  const major = minor / 10 ** digits;
  return Number.isInteger(major) ? String(major) : major.toFixed(digits);
}

const CURRENCIES = ['AED', 'USD', 'EUR', 'GBP', 'SAR', 'INR', 'PKR'];

/**
 * The client's deal (ADR 0063): buyer or seller, deal value and commission. Anyone who can reply
 * in the client's chat keeps it; every change is in the audit log.
 */
export function DealEditor({
  conversationId,
  deal,
  canEdit,
}: {
  conversationId: string;
  deal: DealView;
  canEdit: boolean;
}) {
  const t = useTranslations('pipeline');
  const tc = useTranslations('common');
  const money = useMoney();
  const refresh = useRefreshInbox();
  const toast = useToast();
  const [side, setSide] = useState<DealSide | ''>(deal.side ?? '');
  const [currency, setCurrency] = useState(deal.currency);
  const [value, setValue] = useState(fromMinor(deal.valueMinor, deal.currency));
  const [commission, setCommission] = useState(fromMinor(deal.commissionMinor, deal.currency));
  const key = JSON.stringify(deal);
  useEffect(() => {
    const d = JSON.parse(key) as DealView;
    setSide(d.side ?? '');
    setCurrency(d.currency);
    setValue(fromMinor(d.valueMinor, d.currency));
    setCommission(fromMinor(d.commissionMinor, d.currency));
  }, [key]);
  const valueMinor = toMinor(value, currency);
  const commissionMinor = toMinor(commission, currency);
  const bad = {
    value: Number.isNaN(valueMinor) ? t('notAnAmount') : undefined,
    commission: Number.isNaN(commissionMinor) ? t('notAnAmount') : undefined,
  };
  const save = useMutation({
    mutationFn: () =>
      api(`/inbox/conversations/${conversationId}/contact`, {
        method: 'PATCH',
        body: { deal: { side: side || null, currency, valueMinor, commissionMinor } },
      }),
    onSuccess: () => {
      toast(t('dealSaved'));
      void refresh();
    },
  });
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const changed =
    (side || null) !== deal.side ||
    currency !== deal.currency ||
    valueMinor !== deal.valueMinor ||
    commissionMinor !== deal.commissionMinor;

  if (!canEdit)
    return (
      <section aria-labelledby="deal-h" className="flex flex-col gap-2">
        <h3 id="deal-h" className="font-semibold">
          {t('deal')}
        </h3>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-muted">{t('side')}</dt>
          <dd>{deal.side ? t(`side_${deal.side}`) : '—'}</dd>
          <dt className="text-muted">{t('dealValue')}</dt>
          <dd>{deal.valueMinor === null ? '—' : money.format(deal.valueMinor, deal.currency)}</dd>
          <dt className="text-muted">{t('commission')}</dt>
          <dd>
            {deal.commissionMinor === null
              ? '—'
              : money.format(deal.commissionMinor, deal.currency)}
          </dd>
        </dl>
      </section>
    );

  return (
    <section aria-labelledby="deal-h" className="flex flex-col gap-3">
      <div>
        <h3 id="deal-h" className="font-semibold">
          {t('deal')}
        </h3>
        <p className="text-sm text-muted">{t('dealHelp')}</p>
      </div>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (bad.value || bad.commission) return;
          save.mutate();
        }}
      >
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-sm font-medium">{t('side')}</legend>
          <div className="flex flex-wrap gap-2">
            {DEAL_SIDES.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={side === s}
                onClick={() => {
                  setSide(side === s ? '' : s);
                }}
                className={cn(
                  'rounded-full border px-3 py-1.5 text-sm',
                  side === s
                    ? 'border-primary bg-primary text-primary-fg'
                    : 'border-line hover:bg-surface2',
                )}
              >
                {t(`side_${s}`)}
              </button>
            ))}
          </div>
        </fieldset>
        <div className="grid grid-cols-[6rem_1fr] gap-2">
          <Field label={t('currency')} error={errors['deal.currency']}>
            {(p) => (
              <Select
                {...p}
                value={currency}
                onChange={(e) => {
                  setCurrency(e.target.value);
                }}
              >
                {[...new Set([currency, ...CURRENCIES])].map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('dealValue')} error={bad.value ?? errors['deal.valueMinor']}>
            {(p) => (
              <Input
                {...p}
                inputMode="decimal"
                dir="ltr"
                value={value}
                placeholder="0"
                onChange={(e) => {
                  setValue(e.target.value);
                }}
              />
            )}
          </Field>
        </div>
        <Field
          label={t('commission')}
          hint={t('commissionHint')}
          error={bad.commission ?? errors['deal.commissionMinor']}
        >
          {(p) => (
            <Input
              {...p}
              inputMode="decimal"
              dir="ltr"
              value={commission}
              placeholder="0"
              onChange={(e) => {
                setCommission(e.target.value);
              }}
            />
          )}
        </Field>
        {Object.keys(errors).length ? null : <ProblemNote error={save.error} />}
        <div className="flex justify-end">
          <Button type="submit" busy={save.isPending} disabled={!changed}>
            {tc('save')}
          </Button>
        </div>
      </form>
    </section>
  );
}

/** A slim bar split by stage, for cards and tables. */
export function StageBar({
  stages,
  className,
}: {
  stages: Record<PipelineStage, number>;
  className?: string;
}) {
  const t = useTranslations('pipeline');
  const total = stages.open + stages.signed + stages.won + stages.lost;
  return (
    <div
      className={cn('flex h-2 w-full overflow-hidden rounded-full bg-surface2', className)}
      role="img"
      aria-label={(['open', 'signed', 'won', 'lost'] as const)
        .map((s) => `${t(`stage_${s}`)}: ${String(stages[s])}`)
        .join(', ')}
    >
      {total
        ? (['open', 'signed', 'won', 'lost'] as const).map((s) =>
            stages[s] ? (
              <span
                key={s}
                style={{
                  width: `${String((stages[s] / total) * 100)}%`,
                  backgroundColor: STAGE_SWATCH[s],
                }}
              />
            ) : null,
          )
        : null}
    </div>
  );
}
