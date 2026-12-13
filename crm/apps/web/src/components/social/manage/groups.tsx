'use client';

import type { PublishingGroupView, SocialLibraryOptions } from '@flydesk/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useToast } from '../../toast';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { Dialog } from '../../ui/dialog';
import { Field, Input } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { OPTIONS_KEY, fieldError } from './common';
import { TargetPicker, type Targets } from './create';

/** Named sets of accounts and destinations, e.g. "All UAE pages", picked in one click. */
export function GroupsTab({ options }: { options: SocialLibraryOptions }) {
  const t = useTranslations('socialManage');
  const qc = useQueryClient();
  const [editing, setEditing] = useState<PublishingGroupView | 'new' | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api(`/social/library/groups/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: OPTIONS_KEY });
    },
  });
  const name = (id: string) =>
    options.accounts.find((a) => a.id === id)?.name ??
    options.destinations.find((x) => x.id === id)?.name ??
    '';
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">{t('groupsHelp')}</p>
        {options.can.manage ? (
          <Button
            onClick={() => {
              setEditing('new');
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('newGroup')}
          </Button>
        ) : null}
      </div>
      <ProblemNote error={remove.error} />
      {options.groups.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted">{t('noGroups')}</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {options.groups.map((g) => (
            <Card key={g.id} className="flex flex-col gap-2 p-4">
              <h3 className="font-semibold">{g.name}</h3>
              {g.description ? <p className="text-sm text-muted">{g.description}</p> : null}
              <p className="text-sm">
                {[...g.accountIds, ...g.destinationIds].map(name).filter(Boolean).join(', ')}
              </p>
              {options.can.manage ? (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setEditing(g);
                    }}
                  >
                    <Pencil className="size-4" aria-hidden />
                    {t('edit')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    busy={remove.isPending}
                    onClick={() => {
                      if (window.confirm(t('deleteGroupConfirm'))) remove.mutate(g.id);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                    {t('delete')}
                  </Button>
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      )}
      {editing ? (
        <GroupDialog
          options={options}
          group={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function GroupDialog({
  options,
  group,
  onClose,
}: {
  options: SocialLibraryOptions;
  group: PublishingGroupView | null;
  onClose: () => void;
}) {
  const t = useTranslations('socialManage');
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(group?.name ?? '');
  const [description, setDescription] = useState(group?.description ?? '');
  const [targets, setTargets] = useState<Targets>({
    accountIds: group?.accountIds ?? [],
    destinationIds: group?.destinationIds ?? [],
    groupIds: [],
  });
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        description: description.trim() || null,
        accountIds: targets.accountIds,
        destinationIds: targets.destinationIds,
      };
      return group
        ? api(`/social/library/groups/${group.id}`, { method: 'PUT', body })
        : api('/social/library/groups', { body });
    },
    onSuccess: () => {
      toast(t('saved'));
      void qc.invalidateQueries({ queryKey: OPTIONS_KEY });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={group ? t('editGroup') : t('newGroup')}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('groupName')} error={fieldError(save.error, 'name')}>
          {(p) => (
            <Input
              {...p}
              value={name}
              maxLength={120}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('description')}>
          {(p) => (
            <Input
              {...p}
              value={description}
              maxLength={500}
              onChange={(e) => {
                setDescription(e.target.value);
              }}
            />
          )}
        </Field>
        <TargetPicker
          options={{ ...options, groups: [] }}
          value={targets}
          onChange={setTargets}
          error={fieldError(save.error, 'accountIds')}
        />
        <ProblemNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('close')}
          </Button>
          <Button
            busy={save.isPending}
            onClick={() => {
              save.mutate();
            }}
          >
            {t('save')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
