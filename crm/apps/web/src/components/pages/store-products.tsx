'use client';

import {
  PLAN_PERIODS,
  type ProductFileKind,
  type ProductFileView,
  type ProductStatus,
  type StaffProductView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type SyntheticEvent, useState } from 'react';
import { api, ApiError, upload } from '@/lib/api';
import { useMe } from '@/lib/me';
import { useMoney } from '@/lib/money';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { StoreTabs } from './store-tabs';

export const textareaClass =
  'min-h-24 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-text placeholder:text-muted focus:border-primary focus:outline-none aria-invalid:border-danger';

const STATUS_TONE = { draft: 'neutral', active: 'success', archived: 'warning' } as const;
const KINDS: ProductFileKind[] = ['performance', 'guide', 'preset', 'ea', 'image'];
const ACCEPT: Record<ProductFileKind, string> = {
  performance: 'application/pdf,.pdf',
  guide: 'application/pdf,.pdf',
  preset: '.set',
  ea: '.ex5,.zip',
  image: 'image/png,image/jpeg,image/webp',
};

interface FormState {
  slug: string;
  name: string;
  model: string;
  tagline: string;
  description: string;
  markets: string;
  status: ProductStatus;
  sortOrder: string;
  priceMonthly: string;
  priceYearly: string;
  priceLifetime: string;
  ibFree: boolean;
  installGuide: string;
}

const toForm = (p?: StaffProductView): FormState => ({
  slug: p?.slug ?? '',
  name: p?.name ?? '',
  model: p?.model ?? '',
  tagline: p?.tagline ?? '',
  description: p?.description ?? '',
  markets: p?.markets ?? '',
  status: p?.status ?? 'draft',
  sortOrder: String(p?.sortOrder ?? 0),
  priceMonthly: p?.prices.monthly != null ? String(p.prices.monthly / 100) : '',
  priceYearly: p?.prices.yearly != null ? String(p.prices.yearly / 100) : '',
  priceLifetime: p?.prices.lifetime != null ? String(p.prices.lifetime / 100) : '',
  ibFree: p?.ibFree ?? false,
  installGuide: p?.installGuide ?? '',
});

const cents = (v: string): number | null => {
  const n = Number(v.replace(',', '.'));
  return v.trim() === '' || !Number.isFinite(n) ? null : Math.round(n * 100);
};

function ProductForm({ product, onDone }: { product?: StaffProductView; onDone: () => void }) {
  const t = useTranslations('storeAdmin');
  const ts = useTranslations('store');
  const [f, setF] = useState<FormState>(() => toForm(product));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        slug: f.slug,
        name: f.name,
        model: f.model,
        tagline: f.tagline,
        description: f.description,
        markets: f.markets,
        status: f.status,
        sortOrder: Number(f.sortOrder) || 0,
        priceMonthly: cents(f.priceMonthly),
        priceYearly: cents(f.priceYearly),
        priceLifetime: cents(f.priceLifetime),
        ibFree: f.ibFree,
        installGuide: f.installGuide,
      };
      return product
        ? api(`/store/products/${product.id}`, {
            method: 'PUT',
            body: { version: product.version, product: body },
          })
        : api('/store/products', { body });
    },
    onSuccess: onDone,
  });
  const errors: Record<string, string> =
    save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const err = (k: string) => errors[k] ?? errors[`product.${k}`];
  const set =
    (k: keyof FormState) =>
    (e: { target: { value: string } }): void => {
      setF((x) => ({ ...x, [k]: e.target.value }));
    };
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('name')} error={err('name')}>
          {(p) => <Input {...p} value={f.name} onChange={set('name')} />}
        </Field>
        <Field label={t('model')} hint={t('modelHint')} error={err('model')}>
          {(p) => <Input {...p} value={f.model} onChange={set('model')} />}
        </Field>
        <Field label={t('slug')} hint={t('slugHint')} error={err('slug')}>
          {(p) => <Input {...p} value={f.slug} onChange={set('slug')} dir="ltr" />}
        </Field>
        <Field label={t('markets')} error={err('markets')}>
          {(p) => (
            <Input
              {...p}
              value={f.markets}
              onChange={set('markets')}
              placeholder="XAUUSD, EURUSD"
              dir="ltr"
            />
          )}
        </Field>
      </div>
      <Field label={t('tagline')} error={err('tagline')}>
        {(p) => <Input {...p} value={f.tagline} onChange={set('tagline')} />}
      </Field>
      <Field label={t('description')} error={err('description')}>
        {(p) => (
          <textarea
            {...p}
            className={textareaClass}
            value={f.description}
            onChange={set('description')}
          />
        )}
      </Field>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('prices')}</legend>
        <div className="grid grid-cols-3 gap-3">
          {PLAN_PERIODS.map((k) => {
            const key = `price${k[0]?.toUpperCase() ?? ''}${k.slice(1)}` as
              'priceMonthly' | 'priceYearly' | 'priceLifetime';
            return (
              <Field key={k} label={`${ts(`period.${k}`)} (USD)`} error={err(key)}>
                {(p) => (
                  <Input
                    {...p}
                    value={f[key]}
                    onChange={set(key)}
                    inputMode="decimal"
                    dir="ltr"
                    placeholder={t('notOffered')}
                  />
                )}
              </Field>
            );
          })}
        </div>
      </fieldset>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1 size-4 accent-primary"
          checked={f.ibFree}
          onChange={(e) => {
            setF((x) => ({ ...x, ibFree: e.target.checked }));
          }}
        />
        <span>
          {t('ibFree')}
          <span className="block text-muted">{t('ibFreeHint')}</span>
        </span>
      </label>
      <Field label={t('installGuide')} hint={t('installGuideHint')} error={err('installGuide')}>
        {(p) => (
          <textarea
            {...p}
            className={cn(textareaClass, 'min-h-40 font-mono')}
            value={f.installGuide}
            onChange={set('installGuide')}
          />
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('status')} error={err('status')}>
          {(p) => (
            <Select {...p} value={f.status} onChange={set('status')}>
              {(['draft', 'active', 'archived'] as const).map((s) => (
                <option key={s} value={s}>
                  {t(`statusName.${s}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('sortOrder')} error={err('sortOrder')}>
          {(p) => (
            <Input
              {...p}
              value={f.sortOrder}
              onChange={set('sortOrder')}
              inputMode="numeric"
              dir="ltr"
            />
          )}
        </Field>
      </div>
      {Object.keys(errors).length ? null : <ProblemNote error={save.error} />}
      <Button type="submit" busy={save.isPending}>
        {t('save')}
      </Button>
    </form>
  );
}

function Files({ product, canEdit }: { product: StaffProductView; canEdit: boolean }) {
  const t = useTranslations('storeAdmin');
  const qc = useQueryClient();
  const notify = useToast();
  const [kind, setKind] = useState<ProductFileKind>('performance');
  const add = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.set('kind', kind);
      form.set('file', file);
      return upload<ProductFileView>(`/store/products/${product.id}/files`, form);
    },
    onSuccess: () => {
      notify(t('fileAdded'));
      void qc.invalidateQueries({ queryKey: ['store', 'products'] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/store/files/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['store', 'products'] }),
  });
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-1 text-sm">
        {product.files.map((f) => (
          <li key={f.id} className="flex items-center gap-2">
            <FileText className="size-4 shrink-0 text-muted" aria-hidden />
            <a
              href={`/api/v1/store/files/${f.id}`}
              target="_blank"
              rel="noopener"
              className="min-w-0 truncate text-link hover:underline"
            >
              {f.fileName}
            </a>
            <Badge>{t(`kind.${f.kind}`)}</Badge>
            {canEdit ? (
              <button
                className="ms-auto rounded p-1 text-muted hover:text-danger"
                aria-label={t('removeFile', { name: f.fileName })}
                onClick={() => {
                  if (window.confirm(t('removeFileConfirm', { name: f.fileName })))
                    remove.mutate(f.id);
                }}
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            ) : null}
          </li>
        ))}
        {product.files.length === 0 ? <li className="text-muted">{t('noFiles')}</li> : null}
      </ul>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label={t('fileKind')}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as ProductFileKind);
            }}
            className="h-8 w-auto"
          >
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`kind.${k}`)}
              </option>
            ))}
          </Select>
          <label
            className={cn(
              'inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface2 px-3 text-sm hover:bg-line',
              add.isPending && 'pointer-events-none opacity-60',
            )}
          >
            <Upload className="size-4" aria-hidden />
            {add.isPending ? t('uploading') : t('addFile')}
            <input
              type="file"
              className="sr-only"
              accept={ACCEPT[kind]}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) add.mutate(file);
              }}
            />
          </label>
        </div>
      ) : null}
      <ProblemNote error={add.error ?? remove.error} />
    </div>
  );
}

/** The EA catalogue for staff (Owners and the Founder edit it). */
export function StoreProductsPage() {
  const t = useTranslations('storeAdmin');
  const ts = useTranslations('store');
  const me = useMe();
  const money = useMoney();
  const qc = useQueryClient();
  const canEdit = me.can('product.manage');
  const [editing, setEditing] = useState<StaffProductView | 'new' | null>(null);
  const products = useQuery({
    queryKey: ['store', 'products'],
    queryFn: () => api<StaffProductView[]>('/store/products'),
    enabled: me.can('product.read'),
  });

  return (
    <Page
      title={t('title')}
      permission="product.read"
      actions={
        canEdit ? (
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
      <StoreTabs />
      <QueryState
        query={products}
        empty={products.data?.length === 0 ? <p className="text-muted">{t('empty')}</p> : undefined}
      >
        <div className="grid gap-4 lg:grid-cols-2">
          {products.data?.map((p) => (
            <Card key={p.id} className="flex flex-col gap-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">{p.name}</h2>
                  <p className="text-sm text-muted">
                    {p.model} · <span dir="ltr">{p.slug}</span>
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={STATUS_TONE[p.status]}>{t(`statusName.${p.status}`)}</Badge>
                  {canEdit ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t('edit', { name: p.name })}
                      onClick={() => {
                        setEditing(p);
                      }}
                    >
                      <Pencil className="size-4" aria-hidden />
                    </Button>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap gap-2 text-sm">
                {PLAN_PERIODS.map((k) =>
                  p.prices[k] !== null ? (
                    <span key={k} className="rounded-lg bg-surface2 px-2 py-1">
                      {ts(`period.${k}`)}: <strong>{money(p.prices[k] ?? 0, p.currency)}</strong>
                    </span>
                  ) : null,
                )}
                {p.ibFree ? <Badge tone="primary">{ts('ibFree')}</Badge> : null}
              </div>
              <p className="text-sm text-muted">
                {t('activeLicences', { count: p.activeLicences })}
              </p>
              <Files product={p} canEdit={canEdit} />
              {p.installGuide ? (
                <a
                  href={`/api/v1/store/products/${p.id}/install-guide`}
                  className="text-sm text-link hover:underline"
                >
                  {t('downloadGuide')}
                </a>
              ) : null}
            </Card>
          ))}
        </div>
      </QueryState>
      <Dialog
        open={editing !== null}
        onOpenChange={(o) => {
          if (!o) setEditing(null);
        }}
        title={editing === 'new' ? t('add') : t('editTitle')}
      >
        {editing ? (
          <ProductForm
            key={editing === 'new' ? 'new' : editing.id}
            product={editing === 'new' ? undefined : editing}
            onDone={() => {
              setEditing(null);
              void qc.invalidateQueries({ queryKey: ['store', 'products'] });
            }}
          />
        ) : null}
      </Dialog>
    </Page>
  );
}
