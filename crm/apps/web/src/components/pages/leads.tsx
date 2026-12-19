'use client';

import type { LeadFormView, LeadSetup, LeadView, StaffOption } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardList, Link2Off, Megaphone, MessageCircle, Plus } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { SharingEditor } from '../inbox/auto-assign';
import { useRegisterOptions } from '../lead-register/common';
import { ImportHistory } from '../lead-register/history';
import { LeadRegisterList } from '../lead-register/lead-list';
import { Page } from '../staff-shell';
import { TabBar } from '../ui/tabs';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

const SETUP_KEY = ['leads', 'setup'] as const;

/** The message for one field from a validation problem, if the API named it. */
function fieldError(error: unknown, path: string): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  return error.problem.errors?.find((e) => e.path === path)?.message;
}

/**
 * Meta lead forms (ADR 0041): the Facebook Pages whose Instant Form leads come in, each form's
 * WhatsApp number and consultants, and the latest leads with their answers.
 */
export function LeadsPage() {
  const t = useTranslations('leads');
  const tr = useTranslations('leadRegister');
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const options = useRegisterOptions();
  const raw = params.get('tab');
  const tabs = [
    'register',
    ...(options.data?.can.history ? (['imports'] as const) : []),
    'forms',
  ] as const;
  const tab = (tabs as readonly string[]).includes(raw ?? '') ? (raw as LeadsTab) : 'register';
  return (
    <Page title={t('title')} permission="conversation.assign">
      <TabBar
        label={t('title')}
        value={tab}
        onChange={(k) => {
          router.replace(`${pathname}?tab=${k}`, { scroll: false });
        }}
        tabs={tabs.map((k) => ({ key: k, label: tr(`tab.${k}`) }))}
      />
      {tab === 'register' ? (
        <LeadRegisterList mine={false} importId={params.get('import') ?? undefined} />
      ) : null}
      {tab === 'imports' ? <ImportHistory /> : null}
      {tab === 'forms' ? <MetaLeadForms /> : null}
    </Page>
  );
}

type LeadsTab = 'register' | 'imports' | 'forms';

/** Meta lead forms (ADR 0041), as before. */
function MetaLeadForms() {
  const t = useTranslations('leads');
  const setup = useQuery({
    queryKey: SETUP_KEY,
    queryFn: () => api<LeadSetup>('/leads/setup'),
  });
  const staff = useQuery({
    queryKey: ['inbox', 'staff'],
    queryFn: () => api<StaffOption[]>('/inbox/staff'),
  });

  return (
    <>
      <p className="text-sm text-muted">{t('help')}</p>
      {setup.isPending ? (
        <Spinner label={t('loading')} />
      ) : setup.error ? (
        <ProblemNote error={setup.error} />
      ) : (
        <>
          <PagesCard setup={setup.data} />
          <FormsCard setup={setup.data} staff={staff.data ?? []} />
          <RecentLeads forms={setup.data.forms} />
        </>
      )}
    </>
  );
}

function PagesCard({ setup }: { setup: LeadSetup }) {
  const t = useTranslations('leads');
  const toast = useToast();
  const qc = useQueryClient();
  const [connecting, setConnecting] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  const disconnect = useMutation({
    mutationFn: (id: string) => api(`/leads/pages/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast(t('disconnected'), 'success');
      setLeaving(null);
      void qc.invalidateQueries({ queryKey: SETUP_KEY });
    },
  });
  const pages = setup.pages.filter((p) => p.enabled);

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Megaphone className="size-5" aria-hidden />
            {t('pagesTitle')}
          </h2>
          <p className="mt-1 text-sm text-muted">{t('pagesHelp')}</p>
        </div>
        {setup.can.connectPages ? (
          <Button
            variant="secondary"
            onClick={() => {
              setConnecting(true);
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('connectPage')}
          </Button>
        ) : null}
      </div>
      {pages.length === 0 ? (
        <p className="text-sm text-muted">
          {setup.can.connectPages ? t('noPages') : t('noPagesAskManagement')}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {pages.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
                {p.name}
              </span>
              <span className="text-xs text-muted" dir="ltr">
                {p.pageId}
              </span>
              <Badge tone={p.subscribedAt ? 'success' : 'warning'}>
                {p.subscribedAt ? t('receiving') : t('notReceiving')}
              </Badge>
              {setup.can.connectPages ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setLeaving(p.id);
                  }}
                >
                  <Link2Off className="size-4" aria-hidden />
                  {t('disconnect')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {connecting ? (
        <ConnectPageDialog
          onClose={() => {
            setConnecting(false);
          }}
        />
      ) : null}
      {leaving ? (
        <Dialog
          open
          title={t('disconnectTitle')}
          onOpenChange={(o) => {
            if (!o) setLeaving(null);
          }}
        >
          <p className="text-sm">{t('disconnectBody')}</p>
          {disconnect.error ? <ProblemNote error={disconnect.error} /> : null}
          <div className="mt-4 flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setLeaving(null);
              }}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="danger"
              busy={disconnect.isPending}
              onClick={() => {
                disconnect.mutate(leaving);
              }}
            >
              {t('disconnect')}
            </Button>
          </div>
        </Dialog>
      ) : null}
    </Card>
  );
}

function ConnectPageDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('leads');
  const toast = useToast();
  const qc = useQueryClient();
  const [pageId, setPageId] = useState('');
  const [token, setToken] = useState('');
  const connect = useMutation({
    mutationFn: () => api('/leads/pages', { method: 'POST', body: { pageId, accessToken: token } }),
    onSuccess: () => {
      toast(t('connected'), 'success');
      void qc.invalidateQueries({ queryKey: SETUP_KEY });
      onClose();
    },
  });
  return (
    <Dialog
      open
      title={t('connectPage')}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          connect.mutate();
        }}
      >
        <p className="text-sm text-muted">{t('connectHelp')}</p>
        <Field label={t('pageId')} error={fieldError(connect.error, 'pageId')}>
          {(p) => (
            <Input
              {...p}
              dir="ltr"
              inputMode="numeric"
              autoComplete="off"
              value={pageId}
              onChange={(e) => {
                setPageId(e.target.value);
              }}
            />
          )}
        </Field>
        <Field
          label={t('pageToken')}
          hint={t('pageTokenHint')}
          error={fieldError(connect.error, 'accessToken')}
        >
          {(p) => (
            <Input
              {...p}
              type="password"
              dir="ltr"
              autoComplete="off"
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
              }}
            />
          )}
        </Field>
        {connect.error && !fieldError(connect.error, 'pageId') ? (
          <ProblemNote error={connect.error} />
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type="submit" busy={connect.isPending} disabled={!pageId || !token}>
            {t('connect')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function FormsCard({ setup, staff }: { setup: LeadSetup; staff: StaffOption[] }) {
  const t = useTranslations('leads');
  const [adding, setAdding] = useState(false);
  const pages = setup.pages.filter((p) => p.enabled);
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <ClipboardList className="size-5" aria-hidden />
            {t('formsTitle')}
          </h2>
          <p className="mt-1 text-sm text-muted">{t('formsHelp')}</p>
        </div>
        {pages.length ? (
          <Button
            variant="secondary"
            onClick={() => {
              setAdding(true);
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('addForm')}
          </Button>
        ) : null}
      </div>
      {setup.forms.length === 0 ? (
        <p className="text-sm text-muted">{t('noForms')}</p>
      ) : (
        setup.forms.map((f) => (
          <FormRow key={f.id} form={f} numbers={setup.numbers} staff={staff} />
        ))
      )}
      {adding ? (
        <AddFormDialog
          pages={pages}
          onClose={() => {
            setAdding(false);
          }}
        />
      ) : null}
    </Card>
  );
}

function FormRow({
  form,
  numbers,
  staff,
}: {
  form: LeadFormView;
  numbers: LeadSetup['numbers'];
  staff: StaffOption[];
}) {
  const t = useTranslations('leads');
  const f = useFormatter();
  const dates = useDates();
  const toast = useToast();
  const qc = useQueryClient();
  const setNumber = useMutation({
    mutationFn: (channelAccountId: string | null) =>
      api(`/leads/forms/${form.id}`, { method: 'PATCH', body: { channelAccountId } }),
    onSuccess: () => {
      toast(t('numberSaved'), 'success');
      void qc.invalidateQueries({ queryKey: SETUP_KEY });
    },
  });
  return (
    <SharingEditor
      legend={form.name ?? t('untitledForm', { id: form.formId })}
      path={`/leads/forms/${form.id}/people`}
      queryKey={SETUP_KEY}
      userIds={form.userIds}
      canEdit
      staff={staff}
      offText={t('peopleOff')}
      savedOffText={t('peopleSavedOff')}
    >
      <p className="text-xs text-muted">
        {t('formStats', {
          page: form.pageName,
          count: form.leadCount,
          last: form.lastLeadAt
            ? f.dateTime(new Date(form.lastLeadAt), {
                dateStyle: 'medium',
                timeStyle: 'short',
                timeZone: dates.timeZone,
              })
            : '',
          hasLast: form.lastLeadAt ? 'yes' : 'no',
        })}
      </p>
      {numbers.length > 1 ? (
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">{t('chatFrom')}</span>
          <Select
            className="h-9 max-w-xs"
            value={form.channelAccountId ?? ''}
            disabled={setNumber.isPending}
            onChange={(e) => {
              setNumber.mutate(e.target.value || null);
            }}
          >
            <option value="">{t('firstNumber')}</option>
            {numbers.map((n) => (
              <option key={n.id} value={n.id}>
                {n.displayPhone ? `${n.name} (${n.displayPhone})` : n.name}
              </option>
            ))}
          </Select>
        </label>
      ) : null}
      {setNumber.error ? <ProblemNote error={setNumber.error} /> : null}
    </SharingEditor>
  );
}

function AddFormDialog({ pages, onClose }: { pages: LeadSetup['pages']; onClose: () => void }) {
  const t = useTranslations('leads');
  const toast = useToast();
  const qc = useQueryClient();
  const [leadPageId, setLeadPageId] = useState(pages[0]?.id ?? '');
  const [formId, setFormId] = useState('');
  const [name, setName] = useState('');
  const add = useMutation({
    mutationFn: () =>
      api('/leads/forms', {
        method: 'POST',
        body: { leadPageId, formId, ...(name.trim() ? { name: name.trim() } : {}) },
      }),
    onSuccess: () => {
      toast(t('formAdded'), 'success');
      void qc.invalidateQueries({ queryKey: SETUP_KEY });
      onClose();
    },
  });
  return (
    <Dialog
      open
      title={t('addForm')}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <p className="text-sm text-muted">{t('addFormHelp')}</p>
        {pages.length > 1 ? (
          <Field label={t('page')}>
            {(p) => (
              <Select
                {...p}
                value={leadPageId}
                onChange={(e) => {
                  setLeadPageId(e.target.value);
                }}
              >
                {pages.map((pg) => (
                  <option key={pg.id} value={pg.id}>
                    {pg.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field label={t('formId')} error={fieldError(add.error, 'formId')}>
          {(p) => (
            <Input
              {...p}
              dir="ltr"
              inputMode="numeric"
              autoComplete="off"
              value={formId}
              onChange={(e) => {
                setFormId(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('formName')} hint={t('formNameHint')}>
          {(p) => (
            <Input
              {...p}
              dir="auto"
              maxLength={120}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        {add.error && !fieldError(add.error, 'formId') ? <ProblemNote error={add.error} /> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type="submit" busy={add.isPending} disabled={!leadPageId || !formId}>
            {t('add')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RecentLeads({ forms }: { forms: LeadFormView[] }) {
  const t = useTranslations('leads');
  const [formId, setFormId] = useState('');
  const leads = useQuery({
    queryKey: ['leads', 'list', formId],
    queryFn: () => api<LeadView[]>(`/leads${formId ? `?formId=${formId}` : ''}`),
  });
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t('recentTitle')}</h2>
        {forms.length > 1 ? (
          <Select
            className="h-9 max-w-xs"
            aria-label={t('filterForm')}
            value={formId}
            onChange={(e) => {
              setFormId(e.target.value);
            }}
          >
            <option value="">{t('allForms')}</option>
            {forms.map((f) => (
              <option key={f.id} value={f.formId}>
                {f.name ?? f.formId}
              </option>
            ))}
          </Select>
        ) : null}
      </div>
      {leads.isPending ? (
        <Spinner label={t('loading')} />
      ) : leads.error ? (
        <ProblemNote error={leads.error} />
      ) : leads.data.length === 0 ? (
        <p className="text-sm text-muted">{t('noLeads')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {leads.data.map((l) => (
            <LeadRow key={l.id} lead={l} showForm />
          ))}
        </ul>
      )}
    </Card>
  );
}

const STATUS_TONE = { pending: 'warning', filed: 'success', failed: 'danger' } as const;

/** One lead: who, when, which form, who has it, and the answers they gave. */
export function LeadRow({ lead, showForm }: { lead: LeadView; showForm?: boolean }) {
  const t = useTranslations('leads');
  const f = useFormatter();
  const dates = useDates();
  return (
    <li className="flex flex-col gap-1.5 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium" dir="auto">
          {showForm
            ? (lead.name ?? lead.phone ?? lead.email ?? t('noName'))
            : (lead.formName ?? t('untitledForm', { id: lead.formId }))}
        </span>
        {!showForm ? null : lead.status === 'filed' && !lead.conversationId ? (
          <Badge tone="warning">{t('status_noChat')}</Badge>
        ) : (
          <Badge tone={STATUS_TONE[lead.status]}>{t(`status_${lead.status}`)}</Badge>
        )}
        <span className="ms-auto text-xs text-muted">
          {f.dateTime(new Date(lead.submittedAt), {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: dates.timeZone,
          })}
        </span>
      </div>
      <p className="text-xs text-muted empty:hidden">
        {[
          showForm ? (lead.formName ?? lead.formId) : null,
          showForm && lead.phone ? `⁦${lead.phone}⁩` : null,
          lead.heldByManagement
            ? t('withManagement')
            : lead.assignee
              ? t('withPerson', { name: lead.assignee.name })
              : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {lead.status === 'filed' && !lead.conversationId ? (
        <p className="text-xs text-warning">{t(lead.phone ? 'noNumberNote' : 'noPhoneNote')}</p>
      ) : lead.note ? (
        <p className="text-xs text-warning" dir="ltr">
          {lead.note}
        </p>
      ) : null}
      {lead.answers.length ? (
        <dl className="grid gap-x-4 gap-y-1 rounded-lg bg-surface2 p-2 sm:grid-cols-2">
          {lead.answers.map((a) => (
            <div key={a.name} className="min-w-0">
              <dt className="text-xs text-muted" dir="auto">
                {a.name.replace(/_/g, ' ')}
              </dt>
              <dd className="break-words" dir="auto">
                {a.values.join(', ')}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {showForm && lead.conversationId ? (
        <a
          href={`/inbox?c=${lead.conversationId}`}
          className="flex w-fit items-center gap-1 text-link hover:underline"
        >
          <MessageCircle className="size-4" aria-hidden />
          {t('openChat')}
        </a>
      ) : null}
    </li>
  );
}
