'use client';

import type { AppointmentSettingsInput, AppointmentSettingsView } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

/** The person's own WhatsApp number, for appointment messages when they join as manager. */
export function MyWhatsAppCard() {
  const t = useTranslations('appointments');
  const toast = useToast();
  const qc = useQueryClient();
  const current = useQuery({
    queryKey: ['my-whatsapp'],
    queryFn: () => api<{ phone: string | null }>('/appointments/my-whatsapp'),
  });
  const [phone, setPhone] = useState('');
  useEffect(() => {
    setPhone(current.data?.phone ?? '');
  }, [current.data]);
  const save = useMutation({
    mutationFn: (value: string | null) =>
      api('/appointments/my-whatsapp', { method: 'PUT', body: { phone: value } }),
    onSuccess: () => {
      toast(t('myWhatsAppSaved'), 'success');
      void qc.invalidateQueries({ queryKey: ['my-whatsapp'] });
    },
  });
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  return (
    <Card className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold">{t('myWhatsApp')}</h2>
        <p className="text-sm text-muted">{t('myWhatsAppHelp')}</p>
      </div>
      {current.isPending ? (
        <Spinner />
      ) : (
        <form
          className="flex max-w-md flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(phone.trim() || null);
          }}
        >
          <Field label={t('myWhatsAppNumber')} error={errors.phone}>
            {(p) => (
              <Input
                {...p}
                type="tel"
                inputMode="tel"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                }}
                placeholder="+971501234567"
                dir="ltr"
              />
            )}
          </Field>
          {Object.keys(errors).length ? null : <ProblemNote error={save.error} />}
          <div className="flex gap-2">
            <Button type="submit" busy={save.isPending}>
              {t('save')}
            </Button>
            {current.data?.phone ? (
              <Button
                variant="ghost"
                onClick={() => {
                  save.mutate(null);
                }}
              >
                {t('remove')}
              </Button>
            ) : null}
          </div>
        </form>
      )}
    </Card>
  );
}

const templateKey = (name: string | null, language: string | null) =>
  name && language ? `${name}|${language}` : '';

/** How the business sends reminders: how early, and which templates (ADR 0045). */
export function AppointmentSettingsCard() {
  const t = useTranslations('appointments');
  const toast = useToast();
  const qc = useQueryClient();
  const settings = useQuery({
    queryKey: ['appointment-settings'],
    queryFn: () => api<AppointmentSettingsView>('/appointments/settings'),
  });
  const [form, setForm] = useState<AppointmentSettingsInput | null>(null);
  useEffect(() => {
    if (settings.data) {
      const { numbers: _n, templates: _t, can: _c, ...rest } = settings.data;
      setForm(rest);
    }
  }, [settings.data]);
  const save = useMutation({
    mutationFn: (body: AppointmentSettingsInput) =>
      api<AppointmentSettingsView>('/appointments/settings', { method: 'PUT', body }),
    onSuccess: () => {
      toast(t('settingsSaved'), 'success');
      void qc.invalidateQueries({ queryKey: ['appointment-settings'] });
    },
  });
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const s = settings.data;
  const pick = (value: string) => {
    const [name = '', language = ''] = value.split('|');
    return value ? { name, language } : { name: null, language: null };
  };
  return (
    <Card className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold">{t('settingsTitle')}</h2>
        <p className="text-sm text-muted">{t('settingsHelp')}</p>
      </div>
      {settings.isPending || !form ? (
        settings.error ? (
          <ProblemNote error={settings.error} />
        ) : (
          <Spinner />
        )
      ) : s ? (
        <form
          className="flex max-w-xl flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(form);
          }}
        >
          <fieldset disabled={!s.can.edit} className="flex flex-col gap-4">
            <Field label={t('leadMinutes')} error={errors.leadMinutes}>
              {(p) => (
                <Select
                  {...p}
                  value={form.leadMinutes}
                  onChange={(e) => {
                    setForm({ ...form, leadMinutes: Number(e.target.value) });
                  }}
                >
                  {[10, 15, 30, 45, 60, 120].map((m) => (
                    <option key={m} value={m}>
                      {t('minutesBefore', { count: m })}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              label={t('clientTemplate')}
              error={errors.customerTemplateName}
              hint={t('clientTemplateHint')}
            >
              {(p) => (
                <Select
                  {...p}
                  value={templateKey(form.customerTemplateName, form.customerTemplateLanguage)}
                  onChange={(e) => {
                    const v = pick(e.target.value);
                    setForm({
                      ...form,
                      customerTemplateName: v.name,
                      customerTemplateLanguage: v.language,
                    });
                  }}
                >
                  <option value="">{t('noTemplate')}</option>
                  {s.templates.map((tp) => (
                    <option key={`${tp.name}|${tp.language}`} value={`${tp.name}|${tp.language}`}>
                      {tp.name} ({tp.language}) · {t('variables', { count: tp.bodyVariables })}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              label={t('managerTemplate')}
              error={errors.managerTemplateName}
              hint={t('managerTemplateHint')}
            >
              {(p) => (
                <Select
                  {...p}
                  value={templateKey(form.managerTemplateName, form.managerTemplateLanguage)}
                  onChange={(e) => {
                    const v = pick(e.target.value);
                    setForm({
                      ...form,
                      managerTemplateName: v.name,
                      managerTemplateLanguage: v.language,
                    });
                  }}
                >
                  <option value="">{t('noTemplate')}</option>
                  {s.templates.map((tp) => (
                    <option key={`${tp.name}|${tp.language}`} value={`${tp.name}|${tp.language}`}>
                      {tp.name} ({tp.language}) · {t('variables', { count: tp.bodyVariables })}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('managerNumber')} error={errors.managerChannelAccountId}>
              {(p) => (
                <Select
                  {...p}
                  value={form.managerChannelAccountId ?? ''}
                  onChange={(e) => {
                    setForm({ ...form, managerChannelAccountId: e.target.value || null });
                  }}
                >
                  <option value="">{t('noNumber')}</option>
                  {s.numbers.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                      {n.displayPhone ? ` (${n.displayPhone})` : ''}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </fieldset>
          {Object.keys(errors).length ? null : <ProblemNote error={save.error} />}
          {s.can.edit ? (
            <Button type="submit" busy={save.isPending} className="self-start">
              {t('save')}
            </Button>
          ) : (
            <p className="text-sm text-muted">{t('settingsReadOnly')}</p>
          )}
        </form>
      ) : null}
    </Card>
  );
}
