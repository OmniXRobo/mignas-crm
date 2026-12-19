'use client';

import {
  PIPELINE_STAGES,
  type ClientCard,
  type ClientFieldView,
  type ClientStatusView,
  type ConversationDetail,
} from '@flydesk/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Clock,
  Monitor,
  MessageCircle,
  Phone,
  Search,
  ShoppingBag,
  Store,
  Trophy,
  UserRound,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { clientBoardWithLeads } from '../lead-register/common';
import { LeadDetailsDialog } from '../lead-register/lead-details';
import { useDates } from '@/lib/format';
import { ClientDetails } from '../inbox/client-fields';
import { ChatClientStatus, StatusChip } from '../inbox/client-status';
import { initials } from '../inbox/hooks';
import { DealEditor, StageBadge, STAGE_ICON, STAGE_SWATCH, useMoney } from '../pipeline/pipeline';
import { LABEL_SWATCH } from '../inbox/labels';
import { looksLikePhone, MaskedPhone, maskPhone, telLink, waMeLink } from '../ui/masked-phone';
import { Page } from '../staff-shell';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

const NO_STATUS = 'none';
const NO_ONE = 'none';

/**
 * The client board (ADR 0044): every client the viewer may see as a card coloured by status,
 * grouped by status in the business's order, showing the details marked "on the card". A card
 * opens the client's full details, where status and details can be changed.
 */
export function BoardPage() {
  const t = useTranslations('board');
  const ti = useTranslations('inbox');
  const tw = useTranslations('boardWall');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [showClosed, setShowClosed] = useState(true);
  const [status, setStatus] = useState('');
  const [consultant, setConsultant] = useState('');
  const [open, setOpen] = useState<ClientCard | null>(null);
  // The consultant report links here with ?consultant=<id>.
  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get('consultant');
    if (c) setConsultant(c);
  }, []);
  useEffect(() => {
    const h = setTimeout(() => {
      setSearch(typed.trim());
    }, 300);
    return () => {
      clearTimeout(h);
    };
  }, [typed]);

  const qc = useQueryClient();
  const board = useQuery({
    queryKey: ['inbox', 'board', { search, showClosed }],
    queryFn: () =>
      clientBoardWithLeads(
        new URLSearchParams({
          closed: String(showClosed),
          ...(search ? { search } : {}),
        }),
      ),
    placeholderData: (prev) => prev,
  });

  const consultants = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of board.data?.cards ?? [])
      if (c.consultant) m.set(c.consultant.id, c.consultant.name);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [board.data]);

  const byConsultant = useMemo(
    () =>
      (board.data?.cards ?? []).filter((c) =>
        !consultant
          ? true
          : consultant === NO_ONE
            ? !c.consultant
            : c.consultant?.id === consultant,
      ),
    [board.data, consultant],
  );

  const groups = useMemo(() => {
    const statuses = board.data?.statuses ?? [];
    const out: { key: string; status: ClientStatusView | null; cards: ClientCard[] }[] = [
      ...statuses.map((s) => ({ key: s.id, status: s, cards: [] as ClientCard[] })),
      { key: NO_STATUS, status: null, cards: [] },
    ];
    const at = new Map(out.map((g) => [g.key, g]));
    for (const c of byConsultant) at.get(c.status?.id ?? NO_STATUS)?.cards.push(c);
    return out;
  }, [board.data, byConsultant]);

  const shown = groups.filter((g) => g.cards.length && (!status || g.key === status));
  const cardFields = (board.data?.fields ?? []).filter((f) => f.onCard);

  return (
    <Page
      title={t('title')}
      permission="conversation.read"
      actions={
        <Link
          href="/board/wall"
          className="inline-flex h-10 items-center gap-2 rounded-lg border border-line px-4 text-sm font-medium hover:bg-surface2"
        >
          <Monitor className="size-4" aria-hidden />
          {tw('open')}
        </Link>
      }
    >
      <p className="-mt-3 text-sm text-muted">{t('help')}</p>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <input
            type="search"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
            }}
            aria-label={t('search')}
            placeholder={t('search')}
            className="h-10 w-full rounded-lg border border-line bg-surface ps-9 pe-3 text-sm placeholder:text-muted focus:border-primary focus:outline-none"
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">{t('consultant')}</span>
          <Select
            className="h-10 w-auto"
            value={consultant}
            onChange={(e) => {
              setConsultant(e.target.value);
            }}
          >
            <option value="">{t('allConsultants')}</option>
            {consultants.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
            <option value={NO_ONE}>{ti('unassigned')}</option>
          </Select>
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={showClosed}
            onChange={(e) => {
              setShowClosed(e.target.checked);
            }}
            className="size-4 accent-[var(--fd-primary)]"
          />
          {t('showClosed')}
        </label>
      </div>

      {board.isPending ? (
        <Spinner label={t('loading')} />
      ) : board.error ? (
        <ProblemNote error={board.error} />
      ) : (
        <>
          <div role="group" aria-label={t('filterByStatus')} className="flex flex-wrap gap-2">
            <StatusButton
              label={t('allStatuses')}
              count={byConsultant.length}
              active={!status}
              onClick={() => {
                setStatus('');
              }}
            />
            {groups
              .filter((g) => g.status || g.cards.length)
              .map((g) => (
                <StatusButton
                  key={g.key}
                  label={g.status?.name ?? ti('noStatus')}
                  color={g.status ? LABEL_SWATCH[g.status.color] : undefined}
                  count={g.cards.length}
                  active={status === g.key}
                  onClick={() => {
                    setStatus(status === g.key ? '' : g.key);
                  }}
                />
              ))}
          </div>
          <StageSummary cards={byConsultant} />
          {board.data.truncated ? <p className="text-sm text-warning">{t('truncated')}</p> : null}
          {shown.length === 0 ? (
            <p className="text-muted">
              {search || consultant || status ? t('noMatches') : t('empty')}
            </p>
          ) : (
            shown.map((g) => (
              <section
                key={g.key}
                aria-labelledby={`board-${g.key}`}
                className="flex flex-col gap-3"
              >
                <h2 id={`board-${g.key}`} className="flex items-center gap-2 font-semibold">
                  {g.status ? <StatusChip status={g.status} /> : ti('noStatus')}
                  <span className="text-sm font-normal text-muted">
                    {t('clients', { count: g.cards.length })}
                  </span>
                </h2>
                <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                  {g.cards.map((c) => (
                    <li key={c.contactId}>
                      <ClientCardButton
                        card={c}
                        fields={cardFields}
                        onOpen={() => {
                          setOpen(c);
                        }}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </>
      )}
      {open?.conversationId ? (
        <CardDetails
          card={open}
          fields={board.data?.fields ?? []}
          onClose={() => {
            setOpen(null);
          }}
        />
      ) : open?.leadId ? (
        <LeadDetailsDialog
          id={open.leadId}
          onClose={() => {
            setOpen(null);
            void qc.invalidateQueries({ queryKey: ['inbox', 'board'] });
          }}
        />
      ) : null}
    </Page>
  );
}

function StatusButton({
  label,
  count,
  color,
  active,
  onClick,
}: {
  label: string;
  count: number;
  color?: string | undefined;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm',
        active ? 'border-text bg-surface2 font-medium' : 'border-line hover:bg-surface2',
      )}
    >
      {color ? (
        <span aria-hidden className="size-2.5 rounded-full" style={{ backgroundColor: color }} />
      ) : null}
      <span dir="auto">{label}</span>
      <span className="text-muted">{count}</span>
    </button>
  );
}

function ClientCardButton({
  card,
  fields,
  onOpen,
}: {
  card: ClientCard;
  fields: ClientFieldView[];
  onOpen: () => void;
}) {
  const t = useTranslations('board');
  const ti = useTranslations('inbox');
  const tp = useTranslations('pipeline');
  const dates = useDates();
  const money = useMoney();
  const color = card.status ? LABEL_SWATCH[card.status.color] : LABEL_SWATCH.gray;
  const holder =
    card.consultant?.name ?? (card.heldByManagement ? ti('management') : ti('unassigned'));
  const deal = card.deal;
  return (
    <div className="group relative flex h-full w-full flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-sm transition hover:-translate-y-0.5 hover:shadow-lg motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      <button
        type="button"
        onClick={onOpen}
        className="relative flex flex-1 flex-col text-start focus-visible:outline-2 focus-visible:outline-primary"
      >
        <span
          aria-hidden
          className="absolute inset-x-0 top-0 h-16"
          style={{ backgroundImage: `linear-gradient(135deg, ${color}40, ${color}0D)` }}
        />
        <span className="relative flex items-start gap-3 p-4 pb-2">
          <span
            aria-hidden
            className="flex size-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white shadow-sm ring-2 ring-surface"
            style={{ backgroundColor: color }}
          >
            {looksLikePhone(card.name) ? <UserRound className="size-5" /> : initials(card.name)}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-semibold" dir="auto">
              {looksLikePhone(card.name) ? maskPhone(card.name) : card.name}
            </span>
          </span>
          {card.status?.stage === 'won' ? (
            <Trophy className="size-5 shrink-0" style={{ color: STAGE_SWATCH.won }} aria-hidden />
          ) : null}
        </span>
        <span className="relative flex flex-wrap items-center gap-1.5 px-4">
          {card.status ? (
            <StatusChip status={card.status} small />
          ) : (
            <span className="text-xs text-muted">{ti('noStatus')}</span>
          )}
          {card.status &&
          card.status.name.trim().toLowerCase() !==
            tp(`stage_${card.status.stage}`).toLowerCase() ? (
            <StageBadge stage={card.status.stage} small />
          ) : null}
          {deal?.side ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-line px-1.5 py-px text-[0.6875rem] font-medium">
              {deal.side === 'seller' ? (
                <Store className="size-3" aria-hidden />
              ) : (
                <ShoppingBag className="size-3" aria-hidden />
              )}
              {tp(`side_${deal.side}`)}
            </span>
          ) : null}
        </span>
        {deal?.valueMinor !== null && deal?.valueMinor !== undefined ? (
          <span className="mx-4 mt-3 flex items-baseline justify-between gap-2 rounded-lg bg-surface2 px-3 py-2">
            <span className="text-xs text-muted">{tp('dealValue')}</span>
            <span className="font-semibold tabular-nums">
              {money.format(deal.valueMinor, deal.currency)}
            </span>
          </span>
        ) : null}
        {fields.length ? (
          <dl className="flex flex-col gap-1 px-4 pt-3 text-sm">
            {fields.map((f) => (
              <div key={f.id} className="flex gap-1.5">
                <dt className="shrink-0 text-muted" dir="auto">
                  {f.label}:
                </dt>
                <dd className="min-w-0 truncate" dir="auto">
                  {card.fields[f.id] ?? '—'}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        <span className="mt-auto flex items-center justify-between gap-2 border-t border-line px-4 py-2.5 mt-3 text-xs text-muted">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              aria-hidden
              className="flex size-5 shrink-0 items-center justify-center rounded-full bg-surface2 text-[0.625rem] font-semibold text-text"
            >
              {card.consultant ? initials(card.consultant.name) : <UserRound className="size-3" />}
            </span>
            <span className="truncate">{holder}</span>
          </span>
          <span className="flex shrink-0 items-center gap-1">
            <Clock className="size-3" aria-hidden />
            {card.statusChangedAt
              ? t('since', { when: dates.relative(card.statusChangedAt) })
              : card.lastMessageAt
                ? dates.relative(card.lastMessageAt)
                : '—'}
          </span>
        </span>
      </button>
      <CardActions card={card} />
    </div>
  );
}

/** Number (hidden until the eye is pressed), call, the CRM chat and the WhatsApp app. */
function CardActions({ card }: { card: ClientCard }) {
  const t = useTranslations('board');
  if (!card.phone && !card.conversationId) return null;
  const link =
    'inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-line text-text hover:bg-surface2 focus-visible:outline-2 focus-visible:outline-primary';
  return (
    <div className="flex items-center gap-2 border-t border-line px-4 py-2 text-xs text-muted">
      {card.phone ? (
        <MaskedPhone phone={card.phone} className="min-w-0 flex-1" />
      ) : (
        <span className="flex-1" />
      )}
      {card.phone ? (
        <a href={telLink(card.phone)} className={link} aria-label={t('call')} title={t('call')}>
          <Phone className="size-4" aria-hidden />
        </a>
      ) : null}
      {card.conversationId ? (
        <Link
          href={`/inbox?c=${card.conversationId}`}
          className={link}
          aria-label={t('whatsappChat')}
          title={t('whatsappChat')}
        >
          <MessageCircle className="size-4" aria-hidden />
        </Link>
      ) : null}
      {card.phone ? (
        <a
          href={waMeLink(card.phone)}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(link, 'text-[#25D366]')}
          aria-label={t('whatsappApp')}
          title={t('whatsappApp')}
        >
          <WhatsAppGlyph />
        </a>
      ) : null}
    </div>
  );
}

/** The WhatsApp mark, for the button that opens the WhatsApp app. */
function WhatsAppGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 0 0 4.74 1.21h.01c5.46 0 9.91-4.45 9.91-9.91A9.85 9.85 0 0 0 12.04 2Zm5.8 14.03c-.24.68-1.42 1.3-1.95 1.35-.5.05-.97.23-3.27-.68-2.77-1.09-4.52-3.92-4.66-4.1-.13-.18-1.11-1.48-1.11-2.82 0-1.34.7-2 .95-2.27.25-.27.54-.34.72-.34h.52c.17 0 .39-.06.61.47.23.54.77 1.88.84 2.02.07.13.11.29.02.47-.09.18-.13.29-.27.45-.13.16-.28.35-.4.47-.13.13-.27.28-.12.55.16.27.7 1.15 1.5 1.86 1.03.92 1.9 1.2 2.17 1.34.27.13.43.11.58-.07.16-.18.68-.79.86-1.06.18-.27.36-.23.61-.14.25.09 1.58.75 1.85.88.27.14.45.2.52.32.07.11.07.66-.17 1.32Z" />
    </svg>
  );
}

/** Clients per stage over the cards shown, with their deal values. */
function StageSummary({ cards }: { cards: ClientCard[] }) {
  const tp = useTranslations('pipeline');
  const money = useMoney();
  const by = PIPELINE_STAGES.map((stage) => {
    const list = cards.filter((c) => (c.status?.stage ?? 'open') === stage);
    const sums = new Map<string, number>();
    for (const c of list)
      if (c.deal?.valueMinor)
        sums.set(c.deal.currency, (sums.get(c.deal.currency) ?? 0) + c.deal.valueMinor);
    return {
      stage,
      count: list.length,
      value: [...sums.entries()].map(([currency, minor]) => ({ currency, minor })),
    };
  });
  return (
    <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {by.map((b) => {
        const Icon = STAGE_ICON[b.stage];
        return (
          <li
            key={b.stage}
            className="relative overflow-hidden rounded-2xl border border-line bg-surface p-4 shadow-sm"
          >
            <span
              aria-hidden
              className="absolute -end-6 -top-6 size-20 rounded-full opacity-15"
              style={{ backgroundColor: STAGE_SWATCH[b.stage] }}
            />
            <span className="flex items-center gap-2 text-sm text-muted">
              <Icon className="size-4" style={{ color: STAGE_SWATCH[b.stage] }} aria-hidden />
              {tp(`stage_${b.stage}`)}
            </span>
            <span className="mt-1 block text-2xl font-semibold tabular-nums">{b.count}</span>
            <span className="block truncate text-xs text-muted">
              {b.value.length ? money.totals(b.value, true) : tp('noDealValue')}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The client's full details: contact, consultant, status and every detail, editable here. */
function CardDetails({
  card,
  fields,
  onClose,
}: {
  card: ClientCard;
  fields: ClientFieldView[];
  onClose: () => void;
}) {
  const t = useTranslations('board');
  const ti = useTranslations('inbox');
  const dates = useDates();
  const detail = useQuery({
    queryKey: ['inbox', 'conversation', card.conversationId],
    queryFn: () => api<ConversationDetail>(`/inbox/conversations/${card.conversationId}`),
  });
  const d = detail.data;
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={card.name}
      description={t('detailsHelp')}
    >
      {detail.isPending ? (
        <Spinner label={t('loading')} />
      ) : detail.error || !d ? (
        <ProblemNote error={detail.error} />
      ) : (
        <div className="flex flex-col gap-4">
          <Card className="flex flex-col gap-2 p-4 text-sm">
            <p className="flex items-center gap-2">
              <Phone className="size-4 text-muted" aria-hidden />
              {d.contact.phone ? <MaskedPhone phone={d.contact.phone} /> : '—'}
            </p>
            <p className="flex items-center gap-2">
              <UserRound className="size-4 text-muted" aria-hidden />
              {d.assignee?.name ?? (d.heldByManagement ? ti('management') : ti('unassigned'))}
            </p>
            {d.lastMessageAt ? (
              <p className="text-muted">
                {t('lastMessage', { when: dates.dateTime(d.lastMessageAt) })}
              </p>
            ) : null}
            {card.statusChangedAt ? (
              <p className="text-muted">
                {t('statusSince', { when: dates.dateTime(card.statusChangedAt) })}
              </p>
            ) : null}
          </Card>
          <div className="-mx-4 [&>section]:border-b-0">
            <ChatClientStatus
              conversationId={d.id}
              status={d.contact.status}
              canEdit={d.can.reply}
            />
          </div>
          <DealEditor conversationId={d.id} deal={d.contact.deal} canEdit={d.can.reply} />
          {fields.length || d.can.reply ? (
            <ClientDetails
              conversationId={d.id}
              values={d.contact.fields}
              canEdit={d.can.reply}
              headingId="board-details-h"
            />
          ) : null}
          <Link
            href={`/inbox?c=${d.id}`}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg hover:opacity-90"
          >
            <MessageCircle className="size-4" aria-hidden />
            {t('openChat')}
          </Link>
        </div>
      )}
    </Dialog>
  );
}
