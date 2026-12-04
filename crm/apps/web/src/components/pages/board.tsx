'use client';

import type {
  ClientBoard,
  ClientCard,
  ClientFieldView,
  ClientStatusView,
  ConversationDetail,
} from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { MessageCircle, Phone, Search, UserRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { ClientDetails } from '../inbox/client-fields';
import { ChatClientStatus, StatusChip } from '../inbox/client-status';
import { LABEL_SWATCH } from '../inbox/labels';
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
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [showClosed, setShowClosed] = useState(true);
  const [status, setStatus] = useState('');
  const [consultant, setConsultant] = useState('');
  const [open, setOpen] = useState<ClientCard | null>(null);
  useEffect(() => {
    const h = setTimeout(() => {
      setSearch(typed.trim());
    }, 300);
    return () => {
      clearTimeout(h);
    };
  }, [typed]);

  const board = useQuery({
    queryKey: ['inbox', 'board', { search, showClosed }],
    queryFn: () =>
      api<ClientBoard>(
        `/inbox/client-board?${new URLSearchParams({
          closed: String(showClosed),
          ...(search ? { search } : {}),
        }).toString()}`,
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
    <Page title={t('title')} permission="conversation.read">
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
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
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
      {open ? (
        <CardDetails
          card={open}
          fields={board.data?.fields ?? []}
          onClose={() => {
            setOpen(null);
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
  const dates = useDates();
  const color = card.status ? LABEL_SWATCH[card.status.color] : LABEL_SWATCH.gray;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex h-full w-full flex-col gap-2 rounded-xl border border-line border-s-4 bg-surface p-4 text-start shadow-sm transition hover:shadow-md focus-visible:outline-2 focus-visible:outline-primary"
      style={{
        borderInlineStartColor: color,
        backgroundImage: `linear-gradient(${color}1F, ${color}1F)`,
      }}
    >
      <span className="flex items-start justify-between gap-2">
        <span className="min-w-0 truncate font-semibold" dir="auto">
          {card.name}
        </span>
        {card.status ? <StatusChip status={card.status} small /> : null}
      </span>
      {fields.length ? (
        <dl className="flex flex-col gap-1 text-sm">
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
      <span className="mt-auto flex items-center justify-between gap-2 pt-1 text-xs text-muted">
        <span className="flex min-w-0 items-center gap-1">
          <UserRound className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">
            {card.consultant?.name ?? (card.heldByManagement ? ti('management') : ti('unassigned'))}
          </span>
        </span>
        {card.statusChangedAt ? (
          <span className="shrink-0">
            {t('since', { when: dates.relative(card.statusChangedAt) })}
          </span>
        ) : null}
      </span>
    </button>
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
              <span dir="ltr">{d.contact.phone ?? '—'}</span>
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
