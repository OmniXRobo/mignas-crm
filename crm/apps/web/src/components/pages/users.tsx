'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, LockKeyhole, UserMinus, UserPlus, UsersRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type SyntheticEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

interface UserRow {
  id: string;
  email: string | null;
  loginId: string | null;
  displayName: string;
  status: 'active' | 'invited' | 'suspended' | 'offboarded';
  department: string | null;
  roles: { key: string; name: string; level: number }[];
  lastLoginAt: string | null;
  mfaEnrolled: boolean;
  temporaryPassword: boolean;
}

interface InviteOptions {
  roles: { key: string; name: string; level: number; department: string | null }[];
  departments: { key: string; name: string }[];
}

type Action = { kind: 'reset' | 'password' | 'offboard' | 'roles'; user: UserRow } | null;

export function UsersPage() {
  const t = useTranslations('users');
  const me = useMe();
  const dates = useDates();
  const [inviting, setInviting] = useState(false);
  const [action, setAction] = useState<Action>(null);
  const users = useQuery({
    queryKey: ['users'],
    queryFn: () => api<UserRow[]>('/users'),
    enabled: me.can('user.read'),
  });

  const canInvite = me.can('user.invite');
  const canManage = me.can('user.offboard');
  const canRoles = me.can('role.manage');

  return (
    <Page
      title={t('title')}
      permission="user.read"
      actions={
        canInvite ? (
          <Button
            onClick={() => {
              setInviting(true);
            }}
          >
            <UserPlus className="size-4" aria-hidden />
            {t('invite')}
          </Button>
        ) : null
      }
    >
      {users.isPending ? (
        <Spinner />
      ) : users.error ? (
        <ProblemNote error={users.error} />
      ) : users.data.length === 0 ? (
        <p className="text-muted">{t('empty')}</p>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[760px] text-start text-sm">
            <thead className="bg-surface2 text-xs text-muted">
              <tr>
                <th className="px-4 py-2 text-start font-medium">{t('name')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('department')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('roles')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('status')}</th>
                {me.authenticatorRequired ? (
                  <th className="px-4 py-2 text-start font-medium">{t('authenticator')}</th>
                ) : null}
                <th className="px-4 py-2 text-start font-medium">{t('lastLogin')}</th>
                <th className="px-4 py-2 text-end font-medium">
                  <span className="sr-only">{t('actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {users.data.map((u) => {
                const self = u.id === me.id;
                const live = u.status !== 'offboarded';
                return (
                  <tr key={u.id}>
                    <td className="px-4 py-3">
                      <p className="font-medium">{u.displayName}</p>
                      <p className="text-xs text-muted" dir="ltr">
                        {u.email ?? t('staffIdShown', { id: u.loginId ?? '' })}
                      </p>
                    </td>
                    <td className="px-4 py-3">{u.department ?? '—'}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {u.roles.map((r) => (
                          <Badge key={r.key}>{r.name}</Badge>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        tone={
                          u.temporaryPassword || u.status === 'invited'
                            ? 'warning'
                            : u.status === 'active'
                              ? 'success'
                              : 'neutral'
                        }
                      >
                        {u.temporaryPassword ? t('status_temporary') : t(`status_${u.status}`)}
                      </Badge>
                    </td>
                    {me.authenticatorRequired ? (
                      <td className="px-4 py-3">{u.mfaEnrolled ? t('set') : t('notSet')}</td>
                    ) : null}
                    <td className="px-4 py-3 text-muted">
                      {u.lastLoginAt ? dates.relative(u.lastLoginAt) : '—'}
                    </td>
                    <td className="px-4 py-3">
                      {!self && live ? (
                        <div className="flex justify-end gap-1">
                          {canRoles ? (
                            <IconButton
                              label={t('editRoles')}
                              onClick={() => {
                                setAction({ kind: 'roles', user: u });
                              }}
                            >
                              <UsersRound className="size-4" />
                            </IconButton>
                          ) : null}
                          {canManage && me.authenticatorRequired && u.mfaEnrolled ? (
                            <IconButton
                              label={t('resetAuth')}
                              onClick={() => {
                                setAction({ kind: 'reset', user: u });
                              }}
                            >
                              <KeyRound className="size-4" />
                            </IconButton>
                          ) : null}
                          {canManage ? (
                            <IconButton
                              label={t('newPassword')}
                              onClick={() => {
                                setAction({ kind: 'password', user: u });
                              }}
                            >
                              <LockKeyhole className="size-4" />
                            </IconButton>
                          ) : null}
                          {canManage ? (
                            <IconButton
                              label={t('offboard')}
                              onClick={() => {
                                setAction({ kind: 'offboard', user: u });
                              }}
                            >
                              <UserMinus className="size-4 text-danger" />
                            </IconButton>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      {inviting ? (
        <InviteDialog
          onClose={() => {
            setInviting(false);
          }}
        />
      ) : null}
      {action?.kind === 'reset' ? (
        <ResetDialog
          user={action.user}
          onClose={() => {
            setAction(null);
          }}
        />
      ) : null}
      {action?.kind === 'password' ? (
        <PasswordDialog
          user={action.user}
          onClose={() => {
            setAction(null);
          }}
        />
      ) : null}
      {action?.kind === 'offboard' ? (
        <OffboardDialog
          user={action.user}
          onClose={() => {
            setAction(null);
          }}
        />
      ) : null}
      {action?.kind === 'roles' ? (
        <RolesDialog
          user={action.user}
          onClose={() => {
            setAction(null);
          }}
        />
      ) : null}
    </Page>
  );
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="rounded-md p-2 text-muted hover:bg-surface2 hover:text-text"
    >
      {children}
    </button>
  );
}

function useInviteOptions() {
  return useQuery({
    queryKey: ['invite-options'],
    queryFn: () => api<InviteOptions>('/users/invite-options'),
  });
}

function InviteDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('users');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const options = useInviteOptions();
  const [form, setForm] = useState({
    displayName: '',
    email: '',
    loginId: '',
    password: '',
    departmentKey: '',
  });
  // Staff usually get a staff ID; Owners and Admins an email (the Founder, 2026-10-07).
  const [signIn, setSignIn] = useState<'id' | 'email'>('id');
  const [method, setMethod] = useState<'password' | 'invite'>('password');
  const [roleKeys, setRoleKeys] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);
  const invite = useMutation({
    mutationFn: () =>
      api<{
        userId: string;
        inviteUrl: string | null;
        emailSent: boolean;
        temporaryPassword: string | null;
      }>('/users', {
        body: {
          displayName: form.displayName,
          ...(signIn === 'id'
            ? {
                loginId: form.loginId,
                method: 'password',
                ...(form.password ? { password: form.password } : {}),
              }
            : { email: form.email, method }),
          roleKeys,
          ...(form.departmentKey ? { departmentKey: form.departmentKey } : {}),
        },
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['users'] }),
  });
  const fieldErrors = invite.error instanceof ApiError ? invite.error.fieldErrors() : {};

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    setTouched(true);
    if (roleKeys.length === 0) return;
    invite.mutate();
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('inviteTitle')}
    >
      {invite.data?.temporaryPassword ? (
        <TemporaryPassword
          title={t('created')}
          email={signIn === 'id' ? null : form.email}
          loginId={signIn === 'id' ? form.loginId.trim().toLowerCase() : null}
          password={invite.data.temporaryPassword}
          onClose={onClose}
        />
      ) : invite.data?.inviteUrl ? (
        <div className="flex flex-col gap-3">
          <p role="status" className="font-medium">
            {t('invited')}
          </p>
          <p className="text-sm text-muted">
            {invite.data.emailSent
              ? t('emailSent', { email: form.email })
              : t('emailNotSent', { email: form.email })}
          </p>
          {invite.data.emailSent ? null : <CopyField value={invite.data.inviteUrl} label="URL" />}
          <Button onClick={onClose} className="self-end">
            {tc('close')}
          </Button>
        </div>
      ) : options.isPending ? (
        <Spinner />
      ) : options.error ? (
        <ProblemNote error={options.error} />
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field label={t('displayName')} error={fieldErrors.displayName}>
            {(p) => (
              <Input
                {...p}
                required
                value={form.displayName}
                onChange={(e) => {
                  setForm({ ...form, displayName: e.target.value });
                }}
                autoFocus
              />
            )}
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('signInWith')}</legend>
            <div className="flex flex-wrap gap-4">
              {(['id', 'email'] as const).map((m) => (
                <label key={m} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="signIn"
                    className="size-4 accent-[var(--fd-primary)]"
                    checked={signIn === m}
                    onChange={() => {
                      setSignIn(m);
                    }}
                  />
                  {t(`signIn_${m}`)}
                </label>
              ))}
            </div>
          </fieldset>
          {signIn === 'id' ? (
            <>
              <Field label={t('staffId')} error={fieldErrors.loginId} hint={t('staffIdHint')}>
                {(p) => (
                  <Input
                    {...p}
                    required
                    dir="ltr"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={form.loginId}
                    onChange={(e) => {
                      setForm({ ...form, loginId: e.target.value });
                    }}
                  />
                )}
              </Field>
              <Field
                label={t('firstPassword')}
                error={fieldErrors.password}
                hint={t('firstPasswordHint')}
              >
                {(p) => (
                  <Input
                    {...p}
                    dir="ltr"
                    autoComplete="new-password"
                    value={form.password}
                    onChange={(e) => {
                      setForm({ ...form, password: e.target.value });
                    }}
                  />
                )}
              </Field>
            </>
          ) : (
            <Field label={t('email')} error={fieldErrors.email}>
              {(p) => (
                <Input
                  {...p}
                  type="email"
                  required
                  dir="ltr"
                  value={form.email}
                  onChange={(e) => {
                    setForm({ ...form, email: e.target.value });
                  }}
                />
              )}
            </Field>
          )}
          <Field label={t('department')} error={fieldErrors.departmentKey}>
            {(p) => (
              <Select
                {...p}
                value={form.departmentKey}
                onChange={(e) => {
                  setForm({ ...form, departmentKey: e.target.value });
                }}
              >
                <option value="">{t('noDepartment')}</option>
                {options.data.departments.map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <RolePicker
            roles={options.data.roles}
            value={roleKeys}
            onChange={setRoleKeys}
            error={touched && roleKeys.length === 0 ? t('pickRoles') : fieldErrors.roleKeys}
          />
          {signIn === 'email' ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">{t('signInMethod')}</legend>
              {(['password', 'invite'] as const).map((m) => (
                <label key={m} className="flex items-start gap-2 text-sm">
                  <input
                    type="radio"
                    name="method"
                    className="mt-0.5 size-4 accent-[var(--fd-primary)]"
                    checked={method === m}
                    onChange={() => {
                      setMethod(m);
                    }}
                  />
                  <span>
                    <span className="font-medium">{t(`method_${m}`)}</span>
                    <span className="block text-xs text-muted">{t(`method_${m}_help`)}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : null}
          {Object.keys(fieldErrors).length ? null : <ProblemNote error={invite.error} />}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button type="submit" busy={invite.isPending}>
              {signIn === 'id' || method === 'password' ? t('create') : t('send')}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function RolePicker({
  roles,
  value,
  onChange,
  error,
}: {
  roles: InviteOptions['roles'];
  value: string[];
  onChange: (v: string[]) => void;
  error?: string | undefined;
}) {
  const t = useTranslations('users');
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-medium">{t('roles')}</legend>
      <div className="grid max-h-56 gap-1 overflow-y-auto rounded-lg border border-line p-2 sm:grid-cols-2">
        {roles.map((r) => (
          <label
            key={r.key}
            className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-surface2"
          >
            <input
              type="checkbox"
              className="size-4 accent-[var(--fd-primary)]"
              checked={value.includes(r.key)}
              onChange={(e) => {
                onChange(e.target.checked ? [...value, r.key] : value.filter((k) => k !== r.key));
              }}
            />
            {r.name}
          </label>
        ))}
      </div>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </fieldset>
  );
}

/** Copies a value the person must pass on; shown once, so the copy button matters. */
function CopyField({ value, label }: { value: string; label: string }) {
  const tc = useTranslations('common');
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <Input readOnly value={value} dir="ltr" aria-label={label} className="font-mono" />
      <Button
        variant="secondary"
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
          });
        }}
      >
        <Copy className="size-4" aria-hidden />
        {copied ? tc('copied') : tc('copy')}
      </Button>
    </div>
  );
}

/** The one time a temporary password is shown (ADR 0023); only its hash is kept. */
function TemporaryPassword({
  title,
  email,
  loginId,
  password,
  onClose,
}: {
  title: string;
  email: string | null;
  loginId: string | null;
  password: string;
  onClose: () => void;
}) {
  const t = useTranslations('users');
  const tc = useTranslations('common');
  const { authenticatorRequired } = useMe();
  const help = authenticatorRequired
    ? email
      ? t('tempPasswordHelp', { email })
      : t('tempPasswordHelpId')
    : email
      ? t('tempPasswordHelpSimple', { email })
      : t('tempPasswordHelpIdSimple');
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="font-medium">
        {title}
      </p>
      <p className="text-sm text-muted">{help}</p>
      {loginId ? <CopyField value={loginId} label={t('staffId')} /> : null}
      <CopyField value={password} label={t('tempPassword')} />
      <p className="text-sm text-warning">{t('tempPasswordOnce')}</p>
      <Button onClick={onClose} className="self-end">
        {tc('close')}
      </Button>
    </div>
  );
}

function PasswordDialog({ user, onClose }: { user: UserRow; onClose: () => void }) {
  const t = useTranslations('users');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const reset = useMutation({
    mutationFn: () =>
      api<{ temporaryPassword: string }>(`/users/${user.id}/temporary-password`, {
        method: 'POST',
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['users'] }),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('newPassword')}
    >
      {reset.data ? (
        <TemporaryPassword
          title={t('newPasswordDone', { name: user.displayName })}
          email={user.email}
          loginId={user.loginId}
          password={reset.data.temporaryPassword}
          onClose={onClose}
        />
      ) : (
        <>
          <p className="text-sm">{t('newPasswordConfirm', { name: user.displayName })}</p>
          <div className="mt-4 flex flex-col gap-3">
            <ProblemNote error={reset.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>
                {tc('cancel')}
              </Button>
              <Button
                onClick={() => {
                  reset.mutate();
                }}
                busy={reset.isPending}
              >
                {t('newPassword')}
              </Button>
            </div>
          </div>
        </>
      )}
    </Dialog>
  );
}

function ResetDialog({ user, onClose }: { user: UserRow; onClose: () => void }) {
  const t = useTranslations('users');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const toast = useToast();
  const reset = useMutation({
    mutationFn: () => api(`/users/${user.id}/reset-authenticator`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['users'] });
      toast(t('resetDone', { name: user.displayName }));
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('resetAuth')}
    >
      <p className="text-sm">{t('resetAuthConfirm', { name: user.displayName })}</p>
      <div className="mt-4 flex flex-col gap-3">
        <ProblemNote error={reset.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button
            onClick={() => {
              reset.mutate();
            }}
            busy={reset.isPending}
          >
            {t('resetAuth')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function OffboardDialog({ user, onClose }: { user: UserRow; onClose: () => void }) {
  const t = useTranslations('users');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const offboard = useMutation({
    mutationFn: () => api(`/users/${user.id}/offboard`, { body: { reason } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['users'] });
      toast(t('offboardDone', { name: user.displayName }));
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('offboardTitle', { name: user.displayName })}
      description={t('offboardHelp')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          offboard.mutate();
        }}
      >
        <Field label={t('reason')}>
          {(p) => (
            <Input
              {...p}
              required
              minLength={3}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
              }}
              autoFocus
            />
          )}
        </Field>
        <ProblemNote error={offboard.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button
            type="submit"
            variant="danger"
            busy={offboard.isPending}
            disabled={reason.trim().length < 3}
          >
            {t('offboard')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RolesDialog({ user, onClose }: { user: UserRow; onClose: () => void }) {
  const t = useTranslations('users');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const toast = useToast();
  const options = useInviteOptions();
  const [roleKeys, setRoleKeys] = useState(user.roles.map((r) => r.key));
  const save = useMutation({
    mutationFn: () => api(`/users/${user.id}/roles`, { method: 'PUT', body: { roleKeys } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['users'] });
      toast(t('rolesSaved'));
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('rolesTitle', { name: user.displayName })}
    >
      {options.data ? (
        <div className="flex flex-col gap-4">
          <RolePicker
            roles={options.data.roles}
            value={roleKeys}
            onChange={setRoleKeys}
            error={roleKeys.length === 0 ? t('pickRoles') : undefined}
          />
          <ProblemNote error={save.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button
              onClick={() => {
                save.mutate();
              }}
              busy={save.isPending}
              disabled={roleKeys.length === 0}
            >
              {tc('save')}
            </Button>
          </div>
        </div>
      ) : options.error ? (
        <ProblemNote error={options.error} />
      ) : (
        <Spinner />
      )}
    </Dialog>
  );
}
