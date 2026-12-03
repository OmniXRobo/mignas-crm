'use client';

import type {
  CatalogProduct,
  CatalogView,
  ConversationDetail,
  MessageContent,
  SendProductsRequest,
} from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { Check, Search, ShoppingBag, ShoppingCart, Store } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { createContext, useContext, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field, Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

/** Most products one WhatsApp multi-product message can hold (Meta). */
const MAX_PICK = 30;

/** The chat being shown, so an order can name its products from the catalogue. */
export const ChatIdContext = createContext<string | null>(null);

function useChatCatalog(conversationId: string | null) {
  return useQuery({
    queryKey: ['inbox', 'catalog', conversationId],
    queryFn: () => api<CatalogView>(`/inbox/conversations/${conversationId ?? ''}/catalog`),
    enabled: !!conversationId,
    staleTime: 5 * 60_000,
  });
}

export type ProductsSend = Omit<SendProductsRequest, 'clientId' | 'replyToMessageId'> & {
  preview: MessageContent;
};

/** Pick products from the number's catalogue, or send the whole catalogue (ADR 0042). */
export function ProductsDialog({
  c,
  onSend,
  onClose,
}: {
  c: ConversationDetail;
  onSend: (s: ProductsSend) => void;
  onClose: () => void;
}) {
  const t = useTranslations('catalog');
  const tc = useTranslations('common');
  const catalog = useChatCatalog(c.id);
  const [mode, setMode] = useState<'products' | 'catalog'>('products');
  const [picked, setPicked] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [header, setHeader] = useState('');
  const [body, setBody] = useState('');
  const [footer, setFooter] = useState('');
  const products = catalog.data?.products ?? [];
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s
      ? products.filter(
          (p) => p.name.toLowerCase().includes(s) || p.retailerId.toLowerCase().includes(s),
        )
      : products;
  }, [products, q]);
  const many = mode === 'products' && picked.length > 1;
  const needsBody = mode === 'catalog' || many;
  const ready =
    (mode === 'catalog' || picked.length > 0) &&
    (!many || header.trim().length > 0) &&
    (!needsBody || body.trim().length > 0);

  const toggle = (id: string) => {
    setPicked((p) =>
      p.includes(id)
        ? p.filter((x) => x !== id)
        : mode === 'catalog'
          ? [id]
          : p.length >= MAX_PICK
            ? p
            : [...p, id],
    );
  };

  const send = () => {
    const byId = new Map(products.map((p) => [p.retailerId, p]));
    const b = body.trim();
    const h = header.trim();
    const f = footer.trim();
    const preview: MessageContent =
      mode === 'catalog'
        ? { kind: 'catalog', body: b, ...(f ? { footer: f } : {}) }
        : {
            kind: 'products',
            catalogId: catalog.data?.catalogId ?? '',
            ...(many && h ? { header: h } : {}),
            ...(b ? { body: b } : {}),
            ...(f ? { footer: f } : {}),
            items: picked.map((id) => {
              const p = byId.get(id);
              return {
                retailerId: id,
                ...(p ? { name: p.name } : {}),
                ...(p?.price ? { price: p.price } : {}),
              };
            }),
          };
    onSend({
      mode,
      retailerIds: picked,
      ...(many && h ? { header: h } : {}),
      ...(b ? { body: b } : {}),
      ...(f ? { footer: f } : {}),
      preview,
    });
    onClose();
  };

  return (
    <Dialog
      open
      title={t('title')}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      {catalog.isPending ? (
        <Spinner label={t('loading')} />
      ) : catalog.error ? (
        <ProblemNote error={catalog.error} />
      ) : !catalog.data.catalogId ? (
        <p className="text-sm text-muted">{t('notLinked')}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <div role="radiogroup" aria-label={t('whatToSend')} className="flex gap-2">
            {(['products', 'catalog'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                onClick={() => {
                  setMode(m);
                  setPicked((p) => (m === 'catalog' ? p.slice(0, 1) : p));
                }}
                className={cn(
                  'flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm',
                  mode === m
                    ? 'border-primary bg-surface2 text-link'
                    : 'border-line text-muted hover:bg-surface2',
                )}
              >
                {m === 'products' ? (
                  <ShoppingBag className="size-4" aria-hidden />
                ) : (
                  <Store className="size-4" aria-hidden />
                )}
                {t(m === 'products' ? 'modeProducts' : 'modeCatalog')}
              </button>
            ))}
          </div>
          <p className="text-sm text-muted">
            {mode === 'catalog' ? t('catalogHelp') : t('productsHelp', { max: MAX_PICK })}
          </p>
          {catalog.data.problem ? (
            <p className="text-sm text-warning" dir="ltr">
              {catalog.data.problem}
            </p>
          ) : null}
          <label className="relative block">
            <Search
              className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted"
              aria-hidden
            />
            <Input
              className="ps-9"
              placeholder={t('search')}
              aria-label={t('search')}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
              }}
            />
          </label>
          {products.length === 0 ? (
            <p className="text-sm text-muted">{t('empty')}</p>
          ) : (
            <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto">
              {shown.map((p) => (
                <ProductRow
                  key={p.retailerId}
                  p={p}
                  picked={picked.includes(p.retailerId)}
                  onToggle={() => {
                    toggle(p.retailerId);
                  }}
                />
              ))}
            </ul>
          )}
          {mode === 'products' && picked.length ? (
            <p className="text-xs text-muted">
              {t('picked', { count: picked.length, max: MAX_PICK })}
            </p>
          ) : null}
          {many ? (
            <Field label={t('header')} hint={t('headerHint')}>
              {(a) => (
                <Input
                  {...a}
                  dir="auto"
                  maxLength={60}
                  value={header}
                  onChange={(e) => {
                    setHeader(e.target.value);
                  }}
                />
              )}
            </Field>
          ) : null}
          <Field label={needsBody ? t('body') : t('bodyOptional')}>
            {(a) => (
              <textarea
                {...a}
                dir="auto"
                rows={2}
                maxLength={1024}
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-text focus:border-primary focus:outline-none"
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                }}
              />
            )}
          </Field>
          <Field label={t('footer')}>
            {(a) => (
              <Input
                {...a}
                dir="auto"
                maxLength={60}
                value={footer}
                onChange={(e) => {
                  setFooter(e.target.value);
                }}
              />
            )}
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button disabled={!ready} onClick={send}>
              {t('send')}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function ProductRow({
  p,
  picked,
  onToggle,
}: {
  p: CatalogProduct;
  picked: boolean;
  onToggle: () => void;
}) {
  const t = useTranslations('catalog');
  return (
    <li>
      <button
        type="button"
        aria-pressed={picked}
        onClick={onToggle}
        className={cn(
          'flex w-full items-center gap-3 rounded-lg p-2 text-start text-sm hover:bg-surface2',
          picked && 'bg-surface2',
        )}
      >
        <ProductImage url={p.imageUrl} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium" dir="auto">
            {p.name}
          </span>
          <span className="flex items-center gap-2 text-xs text-muted">
            {p.price ? <bdi>{p.price}</bdi> : null}
            {!p.available ? <Badge tone="warning">{t('outOfStock')}</Badge> : null}
          </span>
        </span>
        <span
          className={cn(
            'flex size-5 shrink-0 items-center justify-center rounded-full border',
            picked ? 'border-primary bg-primary text-primary-fg' : 'border-line',
          )}
          aria-hidden
        >
          {picked ? <Check className="size-3.5" /> : null}
        </span>
      </button>
    </li>
  );
}

function ProductImage({ url }: { url: string | null }) {
  const [broken, setBroken] = useState(false);
  return url && !broken ? (
    // Meta's own product photo from the catalogue; it is not stored by the CRM.
    <img
      src={url}
      alt=""
      className="size-11 shrink-0 rounded-md object-cover"
      referrerPolicy="no-referrer"
      onError={() => {
        setBroken(true);
      }}
    />
  ) : (
    <span className="flex size-11 shrink-0 items-center justify-center rounded-md bg-surface2 text-muted">
      <ShoppingBag className="size-5" aria-hidden />
    </span>
  );
}

type ProductsContent = Extract<MessageContent, { kind: 'products' }>;
type CatalogContent = Extract<MessageContent, { kind: 'catalog' }>;
type OrderContent = Extract<MessageContent, { kind: 'order' }>;

export function ProductsBubble({ c }: { c: ProductsContent }) {
  const t = useTranslations('catalog');
  return (
    <div className="flex min-w-56 flex-col gap-1">
      {c.header ? (
        <p className="font-semibold break-words" dir="auto">
          {c.header}
        </p>
      ) : null}
      <ul className="flex flex-col gap-1">
        {c.items.map((i) => (
          <li
            key={i.retailerId}
            className="flex items-center gap-2 rounded-md bg-surface/60 px-2 py-1.5"
          >
            <ShoppingBag className="size-4 shrink-0 text-link" aria-hidden />
            <span className="min-w-0 flex-1 truncate" dir="auto">
              {i.name ?? i.retailerId}
            </span>
            {i.price ? <bdi className="shrink-0 text-xs text-muted">{i.price}</bdi> : null}
          </li>
        ))}
      </ul>
      {c.body ? (
        <p className="break-words whitespace-pre-wrap" dir="auto">
          {c.body}
        </p>
      ) : null}
      {c.footer ? (
        <p className="text-xs text-muted" dir="auto">
          {c.footer}
        </p>
      ) : null}
      <p className="mt-1 border-t border-line pt-1.5 text-center text-sm text-link">
        {c.items.length > 1 ? t('viewItems', { count: c.items.length }) : t('viewProduct')}
      </p>
    </div>
  );
}

export function CatalogBubble({ c }: { c: CatalogContent }) {
  const t = useTranslations('catalog');
  return (
    <div className="flex min-w-56 flex-col gap-1">
      <p className="flex items-center gap-2 font-semibold">
        <Store className="size-4 text-link" aria-hidden />
        {t('catalogMessage')}
      </p>
      <p className="break-words whitespace-pre-wrap" dir="auto">
        {c.body}
      </p>
      {c.footer ? (
        <p className="text-xs text-muted" dir="auto">
          {c.footer}
        </p>
      ) : null}
      <p className="mt-1 border-t border-line pt-1.5 text-center text-sm text-link">
        {t('viewCatalog')}
      </p>
    </div>
  );
}

export function OrderBubble({ c }: { c: OrderContent }) {
  const t = useTranslations('catalog');
  const f = useFormatter();
  const chatId = useContext(ChatIdContext);
  const catalog = useChatCatalog(chatId);
  const names = new Map((catalog.data?.products ?? []).map((p) => [p.retailerId, p.name]));
  const money = (n: number, currency?: string) =>
    currency ? f.number(n, { style: 'currency', currency }) : f.number(n);
  const currencies = new Set(c.items.map((i) => i.currency));
  const total =
    currencies.size === 1 && c.items.every((i) => i.itemPrice !== undefined)
      ? c.items.reduce((s, i) => s + (i.itemPrice ?? 0) * i.quantity, 0)
      : null;
  const count = c.items.reduce((s, i) => s + i.quantity, 0);
  return (
    <div className="flex min-w-56 flex-col gap-1">
      <p className="flex items-center gap-2 font-semibold">
        <ShoppingCart className="size-4 text-link" aria-hidden />
        {t('order', { count })}
      </p>
      <ul className="flex flex-col gap-0.5 text-sm">
        {c.items.map((i) => (
          <li key={i.retailerId} className="flex items-baseline gap-2">
            <span className="shrink-0 text-muted">{i.quantity} ×</span>
            <span className="min-w-0 flex-1 break-words" dir="auto">
              {names.get(i.retailerId) ?? i.retailerId}
            </span>
            {i.itemPrice !== undefined ? (
              <bdi className="shrink-0 text-xs text-muted">{money(i.itemPrice, i.currency)}</bdi>
            ) : null}
          </li>
        ))}
      </ul>
      {total !== null ? (
        <p className="flex justify-between border-t border-line pt-1 text-sm font-medium">
          <span>{t('total')}</span>
          <bdi>{money(total, c.items[0]?.currency)}</bdi>
        </p>
      ) : null}
      {c.text ? (
        <p className="break-words whitespace-pre-wrap" dir="auto">
          {c.text}
        </p>
      ) : null}
    </div>
  );
}
