'use client';

import type { RegisterActivityView, RegisterLeadView, RegisterOptions } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { amount, useRegisterOptions } from './common';

interface Form {
  name: string;
  email: string;
  leadDate: string;
  currentBusiness: string;
  experience: string;
  interest: string;
  budget: string;
  statusId: string;
}

const blank: Form = {
  name: '',
  email: '',
  leadDate: '',
  currentBusiness: '',
  experience: '',
  interest: '',
  budget: '',
  statusId: '',
};

function formOf(l: RegisterLeadView): Form {
  return {
    name: l.name ?? '',
    email: l.email ?? '',
    leadDate: l.leadDate ?? '',
    currentBusiness: l.currentBusiness ?? '',
    experience: l.experience ?? '',
    interest: l.interest ?? '',
    budget: l.budget === null ? '' : String(l.budget),
    statusId: l.status?.id ?? '',
  };
}

const err = (e: unknown, path: string) =>
  e instanceof ApiError ? e.problem.errors?.find((x) => x.path === path)?.message : undefined;

/** The register's fields as a form (shared by a new lead and a lead's details). */
function LeadFields({
  form,
  set,
  options,
  error,
  disabled,
  extra,
}: {
  form: Form;
  set: (k: keyof Form, v: string) => void;
  options: RegisterOptions | undefined;
  error: unknown;
  disabled: boolean;
  extra?: ReactNode;
}) {
  const t = useTranslations('leadRegister');
  const input = (k: keyof Form, label: string, type = 'text') => (
    <Field label={label} error={err(error, k)}>
      {(p) => (
        <Input
          {...p}
          type={type}
          value={form[k]}
          disabled={disabled}
          inputMode={k === 'budget' ? 'decimal' : undefined}
          dir={k === 'email' ? 'ltr' : 'auto'}
          onChange={(e) => {
            set(k, e.target.value);
          }}
        />
      )}
    </Field>
  );
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {input('name', t('col.name'))}
      {extra}
      {input('email', t('col.email'), 'email')}
      {input('leadDate', t('col.date'), 'date')}
      {input('currentBusiness', t('col.currentBusiness'))}
      {input('experience', t('col.experience'))}
      {input('interest', t('col.interest'))}
      {input('budget', t('col.budget'))}
      <Field label={t('col.status')} error={err(error, 'statusId')}>
        {(p) => (
          <Select
            {...p}
            value={form.statusId}
            disabled={disabled}
            onChange={(e) => {
              set('statusId', e.target.value);
            }}
          >
            <option value="">{t('noStatus')}</option>
            {options?.statuses.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
    </div>
  );
}

/** One lead: every register detail, editable by whoever may change it, and its history. */
export function LeadDetailsDialog({ id, onClose }: { id: string; onClose: (o: boolean) => void }) {
  const t = useTranslations('leadRegister');
  const tc = useTranslations('common');
  const toast = useToast();
  const qc = useQueryClient();
  const options = useRegisterOptions();
  const lead = useQuery({
    queryKey: ['lead-register', 'lead', id],
    queryFn: () => api<RegisterLeadView>(`/lead-register/leads/${id}`),
  });
  const [form, setForm] = useState<Form | null>(null);
  const shown = form ?? (lead.data ? formOf(lead.data) : blank);
  const save = useMutation({
    mutationFn: () => {
      const l = lead.data;
      if (!l) throw new Error('not loaded');
      const before = formOf(l);
      const body: Record<string, unknown> = {};
      const txt = (k: keyof Form) => (shown[k].trim() ? shown[k].trim() : null);
      if (shown.name !== before.name && shown.name.trim()) body.name = shown.name.trim();
      for (const k of ['email', 'leadDate', 'currentBusiness', 'experience', 'interest'] as const)
        if (shown[k] !== before[k]) body[k] = txt(k);
      if (shown.budget !== before.budget) {
        const n = amount(shown.budget);
        if (n === undefined) throw new Error(t('budgetInvalid'));
        body.budget = n;
      }
      if (shown.statusId !== before.statusId) body.statusId = shown.statusId || null;
      if (!Object.keys(body).length) return Promise.resolve(l);
      return api<RegisterLeadView>(`/lead-register/leads/${id}`, { method: 'PATCH', body });
    },
    onSuccess: (v) => {
      qc.setQueryData(['lead-register', 'lead', id], v);
      setForm(null);
      toast(t('saved'), 'success');
      void qc.invalidateQueries({ queryKey: ['lead-register'] });
      void qc.invalidateQueries({ queryKey: ['workspace'] });
    },
  });
  const canEdit = lead.data?.can.edit ?? false;
  return (
    <Dialog open onOpenChange={onClose} wide title={lead.data?.name ?? t('lead')}>
      <QueryState query={lead}>
        {lead.data ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              {lead.data.mobile ? (
                <span>
                  {t('col.mobile')}: <span dir="ltr">{lead.data.mobile}</span>
                </span>
              ) : null}
              {lead.data.consultant ? (
                <span>
                  {t('col.consultant')}: {lead.data.consultant.name}
                </span>
              ) : null}
              {lead.data.conversationId ? (
                <Link
                  href={`/inbox?c=${lead.data.conversationId}`}
                  className="inline-flex items-center gap-1 font-medium text-primary"
                >
                  <MessageCircle className="size-4" aria-hidden />
                  {t('openChat')}
                </Link>
              ) : null}
            </div>
            <LeadFields
              form={shown}
              set={(k, v) => {
                setForm({ ...shown, [k]: v });
              }}
              options={options.data}
              error={save.error}
              disabled={!canEdit}
            />
            {save.error && !(save.error instanceof ApiError && save.error.problem.errors) ? (
              <ProblemNote error={save.error} />
            ) : null}
            {canEdit ? (
              <div className="flex justify-end gap-2">
                {form ? (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setForm(null);
                    }}
                  >
                    {tc('cancel')}
                  </Button>
                ) : null}
                <Button
                  busy={save.isPending}
                  disabled={!form}
                  onClick={() => {
                    save.mutate();
                  }}
                >
                  {tc('save')}
                </Button>
              </div>
            ) : null}
            <p className="text-xs text-muted">{t('meetingsHint')}</p>
            <Activity id={id} />
          </div>
        ) : null}
      </QueryState>
    </Dialog>
  );
}

function Activity({ id }: { id: string }) {
  const t = useTranslations('leadRegister');
  const d = useDates();
  const q = useQuery({
    queryKey: ['lead-register', 'activity', id],
    queryFn: () => api<RegisterActivityView[]>(`/lead-register/leads/${id}/activity`),
  });
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{t('history')}</h3>
      <QueryState
        query={q}
        empty={
          q.data?.length === 0 ? <p className="text-sm text-muted">{t('noHistory')}</p> : undefined
        }
      >
        <ol className="flex flex-col gap-2">
          {q.data?.map((e) => (
            <li key={e.id} className="border-s-2 border-line ps-3 text-sm">
              <p>
                {e.kind === 'status'
                  ? t('historyStatus', { from: e.from ?? '—', to: e.to ?? '—' })
                  : e.from
                    ? t('historyMoved', { from: e.from, to: e.to ?? '—' })
                    : t('historyGiven', { to: e.to ?? '—' })}
              </p>
              <p className="text-xs text-muted">
                {[d.dateTime(e.at), e.by ? t('historyBy', { by: e.by }) : null, e.reason]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </li>
          ))}
        </ol>
      </QueryState>
    </section>
  );
}

/** A lead typed in by hand: for yourself, or for a consultant when you may import for them. */
export function NewLeadDialog({
  options,
  onClose,
}: {
  options: RegisterOptions;
  onClose: () => void;
}) {
  const t = useTranslations('leadRegister');
  const tc = useTranslations('common');
  const me = useMe();
  const toast = useToast();
  const qc = useQueryClient();
  const [form, setForm] = useState<Form>(blank);
  const [mobile, setMobile] = useState('');
  const [consultantId, setConsultantId] = useState(me.id);
  const save = useMutation({
    mutationFn: () => {
      const budget = amount(form.budget);
      if (budget === undefined) throw new Error(t('budgetInvalid'));
      const txt = (k: keyof Form) => (form[k].trim() ? form[k].trim() : null);
      return api<RegisterLeadView>('/lead-register/leads', {
        body: {
          name: form.name.trim(),
          mobile: mobile.trim() || null,
          email: txt('email'),
          leadDate: txt('leadDate'),
          currentBusiness: txt('currentBusiness'),
          experience: txt('experience'),
          interest: txt('interest'),
          budget,
          statusId: form.statusId || null,
          countryCode: options.countryCode,
          ...(consultantId !== me.id ? { consultantId } : {}),
        },
      });
    },
    onSuccess: () => {
      toast(t('created'), 'success');
      void qc.invalidateQueries({ queryKey: ['lead-register'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('newLead')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <LeadFields
          form={form}
          set={(k, v) => {
            setForm((f) => ({ ...f, [k]: v }));
          }}
          options={options}
          error={save.error}
          disabled={false}
          extra={
            <Field label={t('col.mobile')} error={err(save.error, 'mobile')} hint={t('mobileHint')}>
              {(p) => (
                <Input
                  {...p}
                  type="tel"
                  dir="ltr"
                  value={mobile}
                  onChange={(e) => {
                    setMobile(e.target.value);
                  }}
                />
              )}
            </Field>
          }
        />
        {options.consultants.length > 1 ? (
          <Field label={t('col.consultant')}>
            {(p) => (
              <Select
                {...p}
                value={consultantId}
                onChange={(e) => {
                  setConsultantId(e.target.value);
                }}
              >
                {!options.consultants.some((c) => c.id === me.id) ? (
                  <option value={me.id}>{t('myself')}</option>
                ) : null}
                {options.consultants.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        {save.error ? <ProblemNote error={save.error} /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button type="submit" busy={save.isPending} disabled={!form.name.trim()}>
            {t('addLead')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
