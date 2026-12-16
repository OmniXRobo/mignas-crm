'use client';

import {
  type CatalogItem,
  type CatalogManageView,
  type CatalogProductInput,
  type ChannelOption,
  PRODUCT_AVAILABILITY,
  priceFromMeta,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImageOff, Pencil, Plus, ShoppingBag, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiError, api, upload } from '@/lib/api';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

const AVAILABILITY_KEY: Record<string, string> = {
  'in stock': 'inStock',
  'out of stock': 'outOfStock',
  preorder: 'preorder',
  'available for order': 'availableForOrder',
  discontinued: 'discontinued',
};

/** Field errors from the API, for `name` or `data.name` (multipart). */
function errorsOf(e: unknown): (k: string) => string | undefined {
  const all = e instanceof ApiError ? e.fieldErrors() : {};
  return (k) => all[k] ?? all[`data.${k}`];
}

/**
 * The WhatsApp catalogue of each number: add, change and remove products, and make a new
 * catalogue when the number has none (ADR 0063). Products live in Meta's Commerce Manager; this
 * page edits them there through Meta's Catalog API.
 */
export function CataloguePage() {
  const t = useTranslations('catalogue');
  const channels = useQuery({
    queryKey: ['inbox', 'channels'],
    queryFn: () => api<ChannelOption[]>('/inbox/channels'),
  });
  const [channelId, setChannelId] = useState('');
  const channel = channelId || channels.data?.[0]?.id || '';
  const key = ['catalogue', channel];
  const view = useQuery({
    queryKey: key,
    queryFn: () => api<CatalogManageView>(`/inbox/channels/${channel}/catalog/products`),
    enabled: !!channel,
  });
  const [editing, setEditing] = useState<CatalogItem | 'new' | null>(null);

  return (
    <Page
      title={t('title')}
      permission="catalog.manage"
      actions={
        view.data?.catalogId ? (
          <Button
            onClick={() => {
              setEditing('new');
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('add')}
          </Button>
        ) : null
      }
    >
      <p className="-mt-3 text-sm text-muted">{t('help')}</p>
      {channels.isPending ? (
        <Spinner label={t('loading')} />
      ) : channels.error ? (
        <ProblemNote error={channels.error} />
      ) : !channels.data.length ? (
        <Card className="text-sm text-muted">{t('noNumbers')}</Card>
      ) : (
        <>
          {channels.data.length > 1 ? (
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted">{t('number')}</span>
              <Select
                className="h-10 w-auto"
                value={channel}
                onChange={(e) => {
                  setChannelId(e.target.value);
                }}
              >
                {channels.data.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.displayPhone ? ` (${c.displayPhone})` : ''}
                  </option>
                ))}
              </Select>
            </label>
          ) : null}
          {view.isPending ? (
            <Spinner label={t('loading')} />
          ) : view.error ? (
            <ProblemNote error={view.error} />
          ) : !view.data.catalogId ? (
            <NoCatalogue view={view.data} queryKey={key} />
          ) : (
            <>
              {view.data.problem ? (
                <p className="text-sm text-warning" dir="ltr">
                  {view.data.problem}
                </p>
              ) : null}
              <p className="text-sm text-muted">
                {t('count', { count: view.data.items.length })} ·{' '}
                <span dir="ltr">{t('catalogId', { id: view.data.catalogId })}</span>
              </p>
              {!view.data.items.length && !view.data.problem ? (
                <Card className="flex flex-col items-center gap-3 py-10 text-center text-sm text-muted">
                  <ShoppingBag className="size-8" aria-hidden />
                  {t('empty')}
                </Card>
              ) : (
                <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {view.data.items.map((p) => (
                    <li key={p.id}>
                      <ProductCard
                        p={p}
                        onEdit={() => {
                          setEditing(p);
                        }}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
      {editing && channel ? (
        <ProductDialog
          channelId={channel}
          product={editing === 'new' ? null : editing}
          queryKey={key}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
    </Page>
  );
}

function ProductCard({ p, onEdit }: { p: CatalogItem; onEdit: () => void }) {
  const t = useTranslations('catalogue');
  return (
    <Card className="flex h-full gap-3 p-3">
      {p.imageUrl ? (
        // Meta's CDN; next/image would need every Meta host allowed.
        <img
          src={p.imageUrl}
          alt=""
          className="size-20 shrink-0 rounded-lg bg-surface2 object-cover"
          loading="lazy"
        />
      ) : (
        <div className="flex size-20 shrink-0 items-center justify-center rounded-lg bg-surface2 text-muted">
          <ImageOff className="size-6" aria-hidden />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="truncate font-medium" dir="auto">
          {p.name}
        </p>
        <p className="text-sm" dir="ltr">
          {p.price ?? '—'}
        </p>
        <p className="truncate text-xs text-muted" dir="ltr">
          {p.retailerId}
        </p>
        <div className="mt-auto flex items-center justify-between gap-2">
          <Badge tone={p.available ? 'success' : 'warning'}>
            {t(`availability.${AVAILABILITY_KEY[p.availability] ?? 'inStock'}`)}
          </Badge>
          <Button variant="ghost" onClick={onEdit} aria-label={t('editNamed', { name: p.name })}>
            <Pencil className="size-4" aria-hidden />
            {t('edit')}
          </Button>
        </div>
      </div>
    </Card>
  );
}

function NoCatalogue({ view, queryKey }: { view: CatalogManageView; queryKey: string[] }) {
  const t = useTranslations('catalogue');
  const toast = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () =>
      api<CatalogManageView>(`/inbox/channels/${view.channelAccountId}/catalog/new`, {
        body: { name: name.trim() },
      }),
    onSuccess: (v) => {
      qc.setQueryData(queryKey, v);
      void qc.invalidateQueries({ queryKey: ['inbox', 'catalog'] });
      void qc.invalidateQueries({ queryKey: ['inbox', 'channel-catalog'] });
      toast(t('created'), 'success');
    },
  });
  return (
    <Card className="flex flex-col gap-3">
      <p className="text-sm">{t('none')}</p>
      {view.problem ? <p className="text-sm text-warning">{view.problem}</p> : null}
      {view.canLink ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <p className="text-sm text-muted">{t('createHelp')}</p>
          <Field label={t('catalogName')} error={errorsOf(create.error)('name')}>
            {(a) => (
              <Input
                {...a}
                className="max-w-sm"
                value={name}
                maxLength={100}
                required
                dir="auto"
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            )}
          </Field>
          {create.error && !errorsOf(create.error)('name') ? (
            <ProblemNote error={create.error} />
          ) : null}
          <div>
            <Button type="submit" busy={create.isPending}>
              {t('create')}
            </Button>
          </div>
        </form>
      ) : (
        <p className="text-sm text-muted">{t('askFounder')}</p>
      )}
    </Card>
  );
}

function ProductDialog({
  channelId,
  product,
  queryKey,
  onClose,
}: {
  channelId: string;
  product: CatalogItem | null;
  queryKey: string[];
  onClose: () => void;
}) {
  const t = useTranslations('catalogue');
  const tc = useTranslations('common');
  const toast = useToast();
  const qc = useQueryClient();
  const [form, setForm] = useState({
    retailerId: product?.retailerId ?? '',
    name: product?.name ?? '',
    description: product?.description ?? '',
    price: priceFromMeta(product?.price ?? null),
    currency: product?.currency ?? 'AED',
    availability: product?.availability ?? 'in stock',
    url: product?.url ?? '',
    brand: product?.brand ?? '',
    imageUrl: '',
  });
  const [file, setFile] = useState<File | null>(null);
  const [confirm, setConfirm] = useState(false);
  const set =
    (k: keyof typeof form) =>
    (e: { target: { value: string } }): void => {
      setForm((f) => ({ ...f, [k]: e.target.value }));
    };
  const done = (v: CatalogManageView, message: string) => {
    qc.setQueryData(queryKey, v);
    void qc.invalidateQueries({ queryKey: ['inbox', 'catalog'] });
    void qc.invalidateQueries({ queryKey: ['inbox', 'channel-catalog'] });
    toast(message, 'success');
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const data: CatalogProductInput = {
        ...form,
        availability: form.availability as CatalogProductInput['availability'],
      };
      const fd = new FormData();
      fd.set('data', JSON.stringify(data));
      if (file) fd.set('file', file);
      const base = `/inbox/channels/${channelId}/catalog/products`;
      return upload<CatalogManageView>(product ? `${base}/${product.id}` : base, fd);
    },
    onSuccess: (v) => {
      done(v, product ? t('saved') : t('added'));
    },
  });
  const del = useMutation({
    mutationFn: () =>
      api<CatalogManageView>(`/inbox/channels/${channelId}/catalog/products/${product?.id ?? ''}`, {
        method: 'DELETE',
      }),
    onSuccess: (v) => {
      done(v, t('deleted'));
    },
  });
  const err = errorsOf(save.error);
  const known = ['retailerId', 'name', 'description', 'price', 'currency', 'url', 'brand', 'file'];
  const otherError = save.error && !known.some((k) => err(k));

  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={product ? t('editTitle') : t('addTitle')}
      description={t('dialogHelp')}
    >
      <form
        className="grid grid-cols-1 gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t('name')} error={err('name')}>
          {(a) => (
            <Input
              {...a}
              value={form.name}
              maxLength={150}
              required
              dir="auto"
              onChange={set('name')}
            />
          )}
        </Field>
        <Field label={t('code')} error={err('retailerId')} hint={t('codeHint')}>
          {(a) => (
            <Input
              {...a}
              value={form.retailerId}
              maxLength={100}
              required
              dir="ltr"
              readOnly={!!product}
              onChange={set('retailerId')}
            />
          )}
        </Field>
        <Field label={t('price')} error={err('price')}>
          {(a) => (
            <Input
              {...a}
              value={form.price}
              inputMode="decimal"
              required
              dir="ltr"
              onChange={set('price')}
            />
          )}
        </Field>
        <Field label={t('currency')} error={err('currency')}>
          {(a) => (
            <Input
              {...a}
              value={form.currency}
              maxLength={3}
              required
              dir="ltr"
              onChange={set('currency')}
            />
          )}
        </Field>
        <div className="sm:col-span-2">
          <Field label={t('description')} error={err('description')}>
            {(a) => (
              <textarea
                {...a}
                value={form.description}
                maxLength={5000}
                rows={4}
                dir="auto"
                onChange={set('description')}
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none aria-invalid:border-danger"
              />
            )}
          </Field>
        </div>
        <Field label={t('availabilityLabel')}>
          {(a) => (
            <Select {...a} value={form.availability} onChange={set('availability')}>
              {PRODUCT_AVAILABILITY.map((v) => (
                <option key={v} value={v}>
                  {t(`availability.${AVAILABILITY_KEY[v] ?? 'inStock'}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('brand')} error={err('brand')}>
          {(a) => (
            <Input {...a} value={form.brand} maxLength={100} dir="auto" onChange={set('brand')} />
          )}
        </Field>
        <div className="sm:col-span-2">
          <Field label={t('link')} error={err('url')} hint={t('linkHint')}>
            {(a) => <Input {...a} value={form.url} type="url" dir="ltr" onChange={set('url')} />}
          </Field>
        </div>
        <div className="flex flex-col gap-2 sm:col-span-2">
          <Field label={t('photo')} error={err('file') ?? err('imageUrl')} hint={t('photoHint')}>
            {(a) => (
              <Input
                {...a}
                type="file"
                accept="image/jpeg,image/png"
                className="h-auto py-2"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                }}
              />
            )}
          </Field>
          {product?.imageUrl && !file ? (
            <p className="text-xs text-muted">{t('photoKept')}</p>
          ) : null}
        </div>
        {otherError ? (
          <div className="sm:col-span-2">
            <ProblemNote error={save.error} />
          </div>
        ) : null}
        <ProblemNote error={del.error} />
        <div className="flex flex-wrap justify-between gap-2 sm:col-span-2">
          {product ? (
            confirm ? (
              <div className="flex flex-col gap-2">
                <p className="text-sm text-danger">{t('deleteConfirm', { name: product.name })}</p>
                <div className="flex gap-2">
                  <Button
                    variant="danger"
                    busy={del.isPending}
                    onClick={() => {
                      del.mutate();
                    }}
                  >
                    {t('deleteYes')}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setConfirm(false);
                    }}
                  >
                    {tc('cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                variant="ghost"
                className="text-danger"
                onClick={() => {
                  setConfirm(true);
                }}
              >
                <Trash2 className="size-4" aria-hidden />
                {t('delete')}
              </Button>
            )
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button type="submit" busy={save.isPending}>
              {product ? t('save') : t('addButton')}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
