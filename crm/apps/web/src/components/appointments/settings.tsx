'use client';

import type {
  AppointmentSettingsInput,
  AppointmentSettingsView,
  MeetingProvidersView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useState } from 'react';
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

function Check({
  checked,
  onChange,
  label,
  help,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  help?: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => {
          onChange(e.target.checked);
        }}
        className="mt-0.5 size-4 shrink-0 accent-[var(--fd-primary)]"
      />
      <span>
        <span className="font-medium">{label}</span>
        {help ? <span className="block text-muted">{help}</span> : null}
      </span>
    </label>
  );
}

function ProviderSection({
  title,
  connected,
  status,
  setup,
  children,
}: {
  title: string;
  connected: boolean;
  status: string;
  setup: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations('appointments');
  return (
    <section className="flex flex-col gap-3 border-t border-line pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{title}</h3>
        <span
          className={
            connected
              ? 'rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary'
              : 'rounded-full bg-surface2 px-2 py-0.5 text-xs font-medium text-muted'
          }
        >
          {connected ? t('connected') : t('notConnected')}
        </span>
      </div>
      {connected ? <p className="text-sm text-muted">{status}</p> : null}
      {setup}
      {children}
    </section>
  );
}

/** The business's own Zoom and Google Meet accounts for making meeting links (ADR 0046). */
export function MeetingLinksCard() {
  const t = useTranslations('appointments');
  const toast = useToast();
  const qc = useQueryClient();
  const view = useQuery({
    queryKey: ['meeting-providers'],
    queryFn: () => api<MeetingProvidersView>('/appointments/meeting-providers'),
  });
  const v = view.data;
  const [zoom, setZoom] = useState({
    accountId: '',
    clientId: '',
    clientSecret: '',
    hostUser: 'me',
    perConsultant: false,
  });
  const [meet, setMeet] = useState({
    serviceAccountKey: '',
    hostEmail: '',
    perConsultant: false,
    openAccess: true,
  });
  useEffect(() => {
    if (v?.zoom)
      setZoom({
        accountId: v.zoom.accountId,
        clientId: v.zoom.clientId,
        clientSecret: '',
        hostUser: v.zoom.hostUser,
        perConsultant: v.zoom.perConsultant,
      });
    if (v?.googleMeet)
      setMeet({
        serviceAccountKey: '',
        hostEmail: v.googleMeet.hostEmail,
        perConsultant: v.googleMeet.perConsultant,
        openAccess: v.googleMeet.openAccess,
      });
  }, [v]);
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['meeting-providers'] });
  };
  const saveZoom = useMutation({
    mutationFn: () =>
      api<MeetingProvidersView>('/appointments/meeting-providers', {
        method: 'PUT',
        body: { provider: 'zoom', ...zoom, hostUser: zoom.hostUser.trim() || 'me' },
      }),
    onSuccess: () => {
      toast(t('zoomSaved'), 'success');
      done();
    },
  });
  const saveMeet = useMutation({
    mutationFn: () =>
      api<MeetingProvidersView>('/appointments/meeting-providers', {
        method: 'PUT',
        body: { provider: 'google_meet', ...meet },
      }),
    onSuccess: () => {
      toast(t('meetSaved'), 'success');
      setMeet((m) => ({ ...m, serviceAccountKey: '' }));
      done();
    },
  });
  const remove = useMutation({
    mutationFn: (provider: 'zoom' | 'google_meet') =>
      api(`/appointments/meeting-providers/${provider}`, { method: 'DELETE' }),
    onSuccess: done,
  });
  const zErr = saveZoom.error instanceof ApiError ? saveZoom.error.fieldErrors() : {};
  const mErr = saveMeet.error instanceof ApiError ? saveMeet.error.fieldErrors() : {};
  const edit = v?.can.edit ?? false;
  const textarea =
    'w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-xs focus:border-primary focus:outline-none';

  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold">{t('linksTitle')}</h2>
        <p className="text-sm text-muted">{t('linksHelp')}</p>
      </div>
      {view.isPending ? (
        <Spinner />
      ) : view.error ? (
        <ProblemNote error={view.error} />
      ) : v ? (
        <>
          <ProviderSection
            title="Zoom"
            connected={Boolean(v.zoom)}
            status={t('zoomStatus', {
              host: v.zoom?.hostUser === 'me' ? t('linkHostOwner') : (v.zoom?.hostUser ?? ''),
            })}
            setup={edit ? <p className="text-sm text-muted">{t('zoomSetup')}</p> : null}
          >
            {edit ? (
              <form
                className="flex max-w-xl flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  saveZoom.mutate();
                }}
              >
                <Field label={t('zoomAccountId')} error={zErr.accountId}>
                  {(p) => (
                    <Input
                      {...p}
                      value={zoom.accountId}
                      onChange={(e) => {
                        setZoom({ ...zoom, accountId: e.target.value });
                      }}
                      autoComplete="off"
                      dir="ltr"
                    />
                  )}
                </Field>
                <Field label={t('zoomClientId')} error={zErr.clientId}>
                  {(p) => (
                    <Input
                      {...p}
                      value={zoom.clientId}
                      onChange={(e) => {
                        setZoom({ ...zoom, clientId: e.target.value });
                      }}
                      autoComplete="off"
                      dir="ltr"
                    />
                  )}
                </Field>
                <Field
                  label={t('zoomClientSecret')}
                  error={zErr.clientSecret}
                  hint={v.zoom ? t('secretKept') : undefined}
                >
                  {(p) => (
                    <Input
                      {...p}
                      type="password"
                      value={zoom.clientSecret}
                      onChange={(e) => {
                        setZoom({ ...zoom, clientSecret: e.target.value });
                      }}
                      autoComplete="new-password"
                      dir="ltr"
                    />
                  )}
                </Field>
                <Field label={t('zoomHost')} error={zErr.hostUser} hint={t('zoomHostHint')}>
                  {(p) => (
                    <Input
                      {...p}
                      value={zoom.hostUser}
                      onChange={(e) => {
                        setZoom({ ...zoom, hostUser: e.target.value });
                      }}
                      placeholder="me"
                      dir="ltr"
                    />
                  )}
                </Field>
                <Check
                  checked={zoom.perConsultant}
                  onChange={(perConsultant) => {
                    setZoom({ ...zoom, perConsultant });
                  }}
                  label={t('perConsultant')}
                  help={t('zoomPerConsultantHelp')}
                />
                {Object.keys(zErr).length ? null : <ProblemNote error={saveZoom.error} />}
                <div className="flex gap-2">
                  <Button type="submit" busy={saveZoom.isPending}>
                    {v.zoom ? t('save') : t('connect')}
                  </Button>
                  {v.zoom ? (
                    <Button
                      variant="ghost"
                      busy={remove.isPending && remove.variables === 'zoom'}
                      onClick={() => {
                        remove.mutate('zoom');
                      }}
                    >
                      {t('disconnect')}
                    </Button>
                  ) : null}
                </div>
              </form>
            ) : null}
          </ProviderSection>

          <ProviderSection
            title="Google Meet"
            connected={Boolean(v.googleMeet)}
            status={t('meetStatus', {
              host: v.googleMeet?.hostEmail ?? '',
              account: v.googleMeet?.clientEmail ?? '',
            })}
            setup={edit ? <p className="text-sm text-muted">{t('meetSetup')}</p> : null}
          >
            {edit ? (
              <form
                className="flex max-w-xl flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  saveMeet.mutate();
                }}
              >
                <Field
                  label={t('meetKey')}
                  error={mErr.serviceAccountKey}
                  hint={v.googleMeet ? t('secretKept') : t('meetKeyHint')}
                >
                  {(p) => (
                    <textarea
                      {...p}
                      value={meet.serviceAccountKey}
                      onChange={(e) => {
                        setMeet({ ...meet, serviceAccountKey: e.target.value });
                      }}
                      rows={4}
                      spellCheck={false}
                      autoComplete="off"
                      dir="ltr"
                      placeholder={'{ "type": "service_account", … }'}
                      className={textarea}
                    />
                  )}
                </Field>
                <Field label={t('meetHost')} error={mErr.hostEmail} hint={t('meetHostHint')}>
                  {(p) => (
                    <Input
                      {...p}
                      type="email"
                      value={meet.hostEmail}
                      onChange={(e) => {
                        setMeet({ ...meet, hostEmail: e.target.value });
                      }}
                      placeholder="meetings@yourcompany.com"
                      dir="ltr"
                    />
                  )}
                </Field>
                <Check
                  checked={meet.perConsultant}
                  onChange={(perConsultant) => {
                    setMeet({ ...meet, perConsultant });
                  }}
                  label={t('perConsultant')}
                  help={t('meetPerConsultantHelp')}
                />
                <Check
                  checked={meet.openAccess}
                  onChange={(openAccess) => {
                    setMeet({ ...meet, openAccess });
                  }}
                  label={t('meetOpen')}
                  help={t('meetOpenHelp')}
                />
                {Object.keys(mErr).length ? null : <ProblemNote error={saveMeet.error} />}
                <div className="flex gap-2">
                  <Button type="submit" busy={saveMeet.isPending}>
                    {v.googleMeet ? t('save') : t('connect')}
                  </Button>
                  {v.googleMeet ? (
                    <Button
                      variant="ghost"
                      busy={remove.isPending && remove.variables === 'google_meet'}
                      onClick={() => {
                        remove.mutate('google_meet');
                      }}
                    >
                      {t('disconnect')}
                    </Button>
                  ) : null}
                </div>
              </form>
            ) : null}
          </ProviderSection>
          <ProblemNote error={remove.error} />
          <p className="text-sm text-muted">{t('linksConcurrency')}</p>
        </>
      ) : null}
    </Card>
  );
}
