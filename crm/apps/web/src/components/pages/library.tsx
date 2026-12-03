'use client';

import {
  type ForwardResult,
  LIBRARY_MAX_BYTES,
  type LibraryFileView,
  type LibraryFolderView,
  type LibraryListing,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronRight,
  Download,
  ExternalLink,
  File as FileIcon,
  FileAudio,
  FileText,
  FileVideo,
  Folder,
  FolderInput,
  FolderLock,
  FolderPlus,
  MoreVertical,
  Pencil,
  Search,
  Send,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { type DragEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { DropdownMenu } from 'radix-ui';
import { api, upload } from '@/lib/api';
import { useDates } from '@/lib/format';
import { formatSize, mimeOf } from '../inbox/files';
import { PickChatsDialog } from '../inbox/pick-chats-dialog';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field, Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

const KEY = ['library'] as const;

function contentUrl(id: string, download = false): string {
  return `/api/v1/library/files/${id}/content${download ? '?download=1' : ''}`;
}

function useListing(folderId: string | null, search: string) {
  return useQuery({
    queryKey: [...KEY, { folderId, search }],
    queryFn: () =>
      api<LibraryListing>(
        `/library?${new URLSearchParams({
          ...(search ? { search } : folderId ? { folderId } : {}),
        }).toString()}`,
      ),
    placeholderData: (prev) => prev,
  });
}

function useRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: KEY });
}

const isImage = (m: string) => /^image\/(jpeg|png|webp)$/.test(m);

function KindIcon({ mime, className }: { mime: string; className?: string }) {
  const c = cn('size-5 shrink-0', className);
  if (mime.startsWith('video/')) return <FileVideo className={c} aria-hidden />;
  if (mime.startsWith('audio/')) return <FileAudio className={c} aria-hidden />;
  if (mime === 'application/pdf' || mime.startsWith('text/'))
    return <FileText className={c} aria-hidden />;
  return <FileIcon className={c} aria-hidden />;
}

interface Uploading {
  key: string;
  name: string;
  progress: number;
  error?: string;
}

type Action =
  | { kind: 'newFolder' }
  | { kind: 'renameFolder'; folder: LibraryFolderView }
  | { kind: 'moveFolder'; folder: LibraryFolderView }
  | { kind: 'deleteFolder'; folder: LibraryFolderView }
  | { kind: 'renameFile'; file: LibraryFileView }
  | { kind: 'moveFile'; file: LibraryFileView }
  | { kind: 'deleteFile'; file: LibraryFileView }
  | { kind: 'shareInside'; file: LibraryFileView }
  | { kind: 'preview'; file: LibraryFileView }
  | { kind: 'shareReady'; file: File };

/**
 * The team's shared files, organised in folders like a computer. Any file can go to a client:
 * "Share inside" sends it from the CRM's WhatsApp number; "Share outside" hands it to the phone's
 * share sheet, so a consultant can send it from their own WhatsApp Business app.
 */
export function LibraryPage() {
  const t = useTranslations('files');
  const toast = useToast();
  const refresh = useRefresh();
  const [folderId, setFolderId] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [uploads, setUploads] = useState<Uploading[]>([]);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const h = setTimeout(() => {
      setSearch(typed.trim());
    }, 300);
    return () => {
      clearTimeout(h);
    };
  }, [typed]);

  const list = useListing(folderId, search);
  const data = list.data;

  const open = (id: string | null) => {
    setTyped('');
    setSearch('');
    setFolderId(id);
  };

  const send = async (files: File[]) => {
    const target = search ? null : folderId;
    for (const file of files) {
      const key = crypto.randomUUID();
      if (file.size > LIBRARY_MAX_BYTES) {
        setUploads((u) => [
          ...u,
          { key, name: file.name, progress: 0, error: t('tooBig', { max: '100 MB' }) },
        ]);
        continue;
      }
      setUploads((u) => [...u, { key, name: file.name, progress: 0 }]);
      const form = new FormData();
      if (target) form.append('folderId', target);
      form.append('file', new File([file], file.name, { type: mimeOf(file) }));
      try {
        await upload<LibraryFileView>('/library/files', form, (p) => {
          setUploads((u) => u.map((x) => (x.key === key ? { ...x, progress: p } : x)));
        });
        setUploads((u) => u.filter((x) => x.key !== key));
        void refresh();
      } catch (e) {
        const msg = e instanceof Error ? e.message : t('uploadFailed');
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, error: msg } : x)));
      }
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (!data?.can.upload) return;
    const files = [...e.dataTransfer.files];
    if (files.length) void send(files);
  };

  const shareOutside = async (f: LibraryFileView) => {
    let file: File;
    try {
      const res = await fetch(contentUrl(f.id, true), { credentials: 'same-origin' });
      if (!res.ok) throw new Error(res.statusText);
      file = new File([await res.blob()], f.name, { type: f.mimeType });
    } catch {
      toast(t('shareFailed'), 'danger');
      return;
    }
    if (typeof navigator.canShare !== 'function' || !navigator.canShare({ files: [file] })) {
      download(f);
      toast(t('shareNotSupported'));
      return;
    }
    try {
      await navigator.share({ files: [file], title: f.name });
    } catch (e) {
      // The download took long enough that the browser no longer counts the tap: ask for another.
      if (e instanceof DOMException && e.name === 'NotAllowedError')
        setAction({ kind: 'shareReady', file });
    }
  };

  return (
    <Page
      title={t('title')}
      permission="conversation.read"
      actions={
        data?.can.upload ? (
          <div className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setAction({ kind: 'newFolder' });
              }}
              disabled={!!search}
            >
              <FolderPlus className="size-4" aria-hidden />
              {t('newFolder')}
            </Button>
            <Button onClick={() => picker.current?.click()}>
              <Upload className="size-4" aria-hidden />
              {t('upload')}
            </Button>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                if (files.length) void send(files);
              }}
            />
          </div>
        ) : null
      }
    >
      <p className="-mt-3 text-sm text-muted">{t('help')}</p>
      <div className="relative">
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

      {search ? (
        <p className="text-sm text-muted">{t('searchResults', { q: search })}</p>
      ) : (
        <nav aria-label={t('path')} className="flex flex-wrap items-center gap-1 text-sm">
          <button
            type="button"
            className={cn(
              'rounded px-1.5 py-0.5 hover:bg-surface2',
              data?.path.length ? 'text-link' : 'font-semibold',
            )}
            onClick={() => {
              open(null);
            }}
            onDragOver={(e) => {
              e.preventDefault();
            }}
          >
            {t('allFiles')}
          </button>
          {data?.path.map((p, i) => (
            <span key={p.id} className="flex items-center gap-1">
              <ChevronRight className="size-4 text-muted rtl:rotate-180" aria-hidden />
              <button
                type="button"
                className={cn(
                  'rounded px-1.5 py-0.5 hover:bg-surface2',
                  i === data.path.length - 1 ? 'font-semibold' : 'text-link',
                )}
                aria-current={i === data.path.length - 1 ? 'page' : undefined}
                onClick={() => {
                  open(p.id);
                }}
                dir="auto"
              >
                {p.name}
              </button>
            </span>
          ))}
        </nav>
      )}

      {uploads.length ? (
        <Card className="flex flex-col gap-2 p-3">
          {uploads.map((u) => (
            <div key={u.key} className="flex items-center gap-3 text-sm">
              <span className="min-w-0 flex-1 truncate" dir="auto">
                {u.name}
              </span>
              {u.error ? (
                <>
                  <span className="text-danger">{u.error}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setUploads((x) => x.filter((y) => y.key !== u.key));
                    }}
                  >
                    {t('dismiss')}
                  </Button>
                </>
              ) : (
                <span className="flex w-40 items-center gap-2">
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface2">
                    <span
                      className="block h-full rounded-full bg-primary transition-[width]"
                      style={{ width: `${Math.round(u.progress * 100)}%` }}
                    />
                  </span>
                  <span className="w-10 text-end text-muted tabular-nums">
                    {Math.round(u.progress * 100)}%
                  </span>
                </span>
              )}
            </div>
          ))}
        </Card>
      ) : null}

      <div
        onDragOver={(e) => {
          if (!data?.can.upload || !e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={onDrop}
        className={cn(
          'relative min-h-64 rounded-xl border-2 border-dashed border-transparent transition',
          dragging && 'border-primary bg-primary/5',
        )}
      >
        {list.isPending ? (
          <Spinner label={t('loading')} />
        ) : list.error ? (
          <ProblemNote error={list.error} />
        ) : data && data.folders.length === 0 && data.files.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-16 text-center text-muted">
            <Folder className="size-10" aria-hidden />
            <p>{search ? t('noResults') : t('empty')}</p>
            {data.can.upload && !search ? <p className="text-sm">{t('dropHint')}</p> : null}
          </div>
        ) : data ? (
          <div className="flex flex-col gap-5">
            {data.folders.length ? (
              <section aria-label={t('folders')}>
                <h2 className="mb-2 text-sm font-medium text-muted">{t('folders')}</h2>
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2">
                  {data.folders.map((f) => (
                    <FolderTile
                      key={f.id}
                      folder={f}
                      canManage={data.can.manageFolders}
                      onOpen={() => {
                        open(f.id);
                      }}
                      onAction={setAction}
                    />
                  ))}
                </ul>
              </section>
            ) : null}
            {data.files.length ? (
              <section aria-label={t('filesHeading')}>
                <h2 className="mb-2 text-sm font-medium text-muted">{t('filesHeading')}</h2>
                <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-sm">
                  {data.files.map((f) => (
                    <FileRow
                      key={f.id}
                      file={f}
                      canSend={data.can.upload}
                      onAction={setAction}
                      onShareOutside={() => void shareOutside(f)}
                    />
                  ))}
                </div>
              </section>
            ) : null}
            {data.can.upload && !search ? (
              <p className="text-center text-sm text-muted">{t('dropHint')}</p>
            ) : null}
          </div>
        ) : null}
        {dragging ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-surface/80 text-lg font-medium text-primary">
            {t('dropHere')}
          </div>
        ) : null}
      </div>

      {action ? (
        <ActionDialog
          action={action}
          parentId={folderId}
          canManage={data?.can.manageFolders ?? false}
          onClose={() => {
            setAction(null);
          }}
          onOpenFolder={open}
          onShareOutside={(f) => void shareOutside(f)}
        />
      ) : null}
    </Page>
  );
}

const menuItem =
  'flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-surface2';

function Menu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={label}
        className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface2"
      >
        <MoreVertical className="size-4" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          className="z-50 min-w-48 rounded-lg border border-line bg-surface p-1 shadow-lg"
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Item({
  icon: Icon,
  danger,
  onSelect,
  children,
}: {
  icon: typeof Pencil;
  danger?: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <DropdownMenu.Item className={cn(menuItem, danger && 'text-danger')} onSelect={onSelect}>
      <Icon className={cn('size-4', danger ? 'text-danger' : 'text-muted')} aria-hidden />
      {children}
    </DropdownMenu.Item>
  );
}

function FolderTile({
  folder: f,
  canManage,
  onOpen,
  onAction,
}: {
  folder: LibraryFolderView;
  canManage: boolean;
  onOpen: () => void;
  onAction: (a: Action) => void;
}) {
  const t = useTranslations('files');
  const Icon = f.managersOnly ? FolderLock : Folder;
  return (
    <li className="flex items-center gap-1 rounded-lg border border-line bg-surface ps-3 pe-1 hover:bg-surface2">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 py-2.5 text-start"
      >
        <Icon className="size-6 shrink-0 fill-primary/20 text-primary" aria-hidden />
        <span className="min-w-0">
          <span className="block truncate font-medium" dir="auto">
            {f.name}
          </span>
          <span className="block text-xs text-muted">
            {f.managersOnly ? `${t('managersOnly')} · ` : ''}
            {t('itemCount', { count: f.folders + f.files })}
          </span>
        </span>
      </button>
      {f.canEdit ? (
        <Menu label={t('folderActions', { name: f.name })}>
          <Item
            icon={Pencil}
            onSelect={() => {
              onAction({ kind: 'renameFolder', folder: f });
            }}
          >
            {canManage ? t('editFolder') : t('rename')}
          </Item>
          <Item
            icon={FolderInput}
            onSelect={() => {
              onAction({ kind: 'moveFolder', folder: f });
            }}
          >
            {t('move')}
          </Item>
          <Item
            icon={Trash2}
            danger
            onSelect={() => {
              onAction({ kind: 'deleteFolder', folder: f });
            }}
          >
            {t('delete')}
          </Item>
        </Menu>
      ) : null}
    </li>
  );
}

function FileRow({
  file: f,
  canSend,
  onAction,
  onShareOutside,
}: {
  file: LibraryFileView;
  canSend: boolean;
  onAction: (a: Action) => void;
  onShareOutside: () => void;
}) {
  const t = useTranslations('files');
  const locale = useLocale();
  const dates = useDates();
  const preview = () => {
    if (isImage(f.mimeType)) onAction({ kind: 'preview', file: f });
    else window.open(contentUrl(f.id), '_blank', 'noopener');
  };
  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <button
        type="button"
        onClick={preview}
        className="flex min-w-0 flex-1 items-center gap-3 text-start"
      >
        {isImage(f.mimeType) ? (
          <img
            src={contentUrl(f.id)}
            alt=""
            loading="lazy"
            className="size-10 shrink-0 rounded object-cover"
          />
        ) : (
          <span className="flex size-10 shrink-0 items-center justify-center rounded bg-surface2">
            <KindIcon mime={f.mimeType} className="text-link" />
          </span>
        )}
        <span className="min-w-0">
          <span className="block truncate font-medium" dir="auto">
            {f.name}
          </span>
          <span className="block truncate text-xs text-muted">
            {formatSize(f.size, locale)} · {dates.dateTime(f.createdAt)}
            {f.createdBy ? ` · ${f.createdBy}` : ''}
          </span>
        </span>
      </button>
      {canSend ? (
        <div className="hidden gap-1 sm:flex">
          <Button
            size="sm"
            variant="secondary"
            disabled={!f.sendable}
            title={f.sendable ? undefined : t('notSendable')}
            onClick={() => {
              onAction({ kind: 'shareInside', file: f });
            }}
          >
            <Send className="size-4" aria-hidden />
            {t('shareInside')}
          </Button>
          <Button size="sm" variant="secondary" onClick={onShareOutside}>
            <Share2 className="size-4" aria-hidden />
            {t('shareOutside')}
          </Button>
        </div>
      ) : null}
      <Menu label={t('fileActions', { name: f.name })}>
        <Item icon={ExternalLink} onSelect={preview}>
          {t('open')}
        </Item>
        {canSend ? (
          <>
            {f.sendable ? (
              <Item
                icon={Send}
                onSelect={() => {
                  onAction({ kind: 'shareInside', file: f });
                }}
              >
                {t('shareInside')}
              </Item>
            ) : null}
            <Item icon={Share2} onSelect={onShareOutside}>
              {t('shareOutside')}
            </Item>
          </>
        ) : null}
        <Item
          icon={Download}
          onSelect={() => {
            download(f);
          }}
        >
          {t('download')}
        </Item>
        {f.canEdit ? (
          <>
            <DropdownMenu.Separator className="my-1 h-px bg-line" />
            <Item
              icon={Pencil}
              onSelect={() => {
                onAction({ kind: 'renameFile', file: f });
              }}
            >
              {t('rename')}
            </Item>
            <Item
              icon={FolderInput}
              onSelect={() => {
                onAction({ kind: 'moveFile', file: f });
              }}
            >
              {t('move')}
            </Item>
            <Item
              icon={Trash2}
              danger
              onSelect={() => {
                onAction({ kind: 'deleteFile', file: f });
              }}
            >
              {t('delete')}
            </Item>
          </>
        ) : null}
      </Menu>
    </div>
  );
}

function download(f: LibraryFileView) {
  const a = document.createElement('a');
  a.href = contentUrl(f.id, true);
  a.download = f.name;
  document.body.append(a);
  a.click();
  a.remove();
}

function ActionDialog({
  action,
  parentId,
  canManage,
  onClose,
  onOpenFolder,
  onShareOutside,
}: {
  action: Action;
  parentId: string | null;
  canManage: boolean;
  onClose: () => void;
  onOpenFolder: (id: string | null) => void;
  onShareOutside: (f: LibraryFileView) => void;
}) {
  const t = useTranslations('files');
  switch (action.kind) {
    case 'newFolder':
      return <FolderForm parentId={parentId} canManage={canManage} onClose={onClose} />;
    case 'renameFolder':
      return <FolderForm folder={action.folder} canManage={canManage} onClose={onClose} />;
    case 'renameFile':
      return <RenameFile file={action.file} onClose={onClose} />;
    case 'moveFolder':
      return (
        <MoveDialog
          name={action.folder.name}
          exclude={action.folder.id}
          start={action.folder.parentId}
          path={`/library/folders/${action.folder.id}`}
          field="parentId"
          onClose={onClose}
          onMoved={onOpenFolder}
        />
      );
    case 'moveFile':
      return (
        <MoveDialog
          name={action.file.name}
          start={action.file.folderId}
          path={`/library/files/${action.file.id}`}
          field="folderId"
          onClose={onClose}
          onMoved={onOpenFolder}
        />
      );
    case 'deleteFolder':
      return (
        <ConfirmDelete
          title={t('deleteFolderTitle', { name: action.folder.name })}
          body={t('deleteFolderBody')}
          path={`/library/folders/${action.folder.id}`}
          onClose={onClose}
        />
      );
    case 'deleteFile':
      return (
        <ConfirmDelete
          title={t('deleteFileTitle', { name: action.file.name })}
          body={t('deleteFileBody')}
          path={`/library/files/${action.file.id}`}
          onClose={onClose}
        />
      );
    case 'shareInside':
      return <ShareInside file={action.file} onClose={onClose} />;
    case 'preview':
      return (
        <PreviewDialog
          file={action.file}
          onClose={onClose}
          onShareOutside={() => {
            onShareOutside(action.file);
          }}
        />
      );
    case 'shareReady':
      return <ShareReady file={action.file} onClose={onClose} />;
  }
}

function FolderForm({
  folder,
  parentId = null,
  canManage,
  onClose,
}: {
  folder?: LibraryFolderView;
  parentId?: string | null;
  canManage: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('files');
  const tc = useTranslations('common');
  const refresh = useRefresh();
  const [name, setName] = useState(folder?.name ?? '');
  const [managersOnly, setManagersOnly] = useState(folder?.managersOnly ?? false);
  const save = useMutation({
    mutationFn: () =>
      folder
        ? api(`/library/folders/${folder.id}`, {
            method: 'PATCH',
            body: {
              ...(name.trim() !== folder.name ? { name } : {}),
              ...(canManage && managersOnly !== folder.managersOnly ? { managersOnly } : {}),
            },
          })
        : api('/library/folders', {
            body: { name, parentId, ...(canManage ? { managersOnly } : {}) },
          }),
    onSuccess: () => {
      void refresh();
      onClose();
    },
  });
  const unchanged = !!folder && name.trim() === folder.name && managersOnly === folder.managersOnly;
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={folder ? t('editFolder') : t('newFolder')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (unchanged) onClose();
          else save.mutate();
        }}
      >
        <Field label={t('folderName')}>
          {(p) => (
            <Input
              {...p}
              autoFocus
              value={name}
              maxLength={120}
              dir="auto"
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        {canManage ? (
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={managersOnly}
              onChange={(e) => {
                setManagersOnly(e.target.checked);
              }}
              className="mt-0.5 size-4 accent-[var(--fd-primary)]"
            />
            <span>
              <span className="block font-medium">{t('managersOnly')}</span>
              <span className="block text-muted">{t('managersOnlyHelp')}</span>
            </span>
          </label>
        ) : null}
        <ProblemNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button type="submit" busy={save.isPending} disabled={!name.trim()}>
            {folder ? tc('save') : t('create')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RenameFile({ file, onClose }: { file: LibraryFileView; onClose: () => void }) {
  const t = useTranslations('files');
  const tc = useTranslations('common');
  const refresh = useRefresh();
  const [name, setName] = useState(file.name);
  const save = useMutation({
    mutationFn: () => api(`/library/files/${file.id}`, { method: 'PATCH', body: { name } }),
    onSuccess: () => {
      void refresh();
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('rename')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() === file.name) onClose();
          else save.mutate();
        }}
      >
        <Field label={t('fileName')}>
          {(p) => (
            <Input
              {...p}
              autoFocus
              value={name}
              maxLength={120}
              dir="auto"
              onChange={(e) => {
                setName(e.target.value);
              }}
              onFocus={(e) => {
                const dot = e.target.value.lastIndexOf('.');
                e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length);
              }}
            />
          )}
        </Field>
        <ProblemNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button type="submit" busy={save.isPending} disabled={!name.trim()}>
            {tc('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Browse to a folder and move the item there. */
function MoveDialog({
  name,
  exclude,
  start,
  path,
  field,
  onClose,
  onMoved,
}: {
  name: string;
  exclude?: string;
  start: string | null;
  path: string;
  field: 'parentId' | 'folderId';
  onClose: () => void;
  onMoved: (folderId: string | null) => void;
}) {
  const t = useTranslations('files');
  const tc = useTranslations('common');
  const refresh = useRefresh();
  const [at, setAt] = useState<string | null>(start);
  const list = useListing(at, '');
  const move = useMutation({
    mutationFn: () => api(path, { method: 'PATCH', body: { [field]: at } }),
    onSuccess: () => {
      void refresh();
      onMoved(at);
      onClose();
    },
  });
  const crumbs = list.data?.path ?? [];
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('moveTitle', { name })}
    >
      <div className="flex flex-col gap-3">
        <nav className="flex flex-wrap items-center gap-1 text-sm">
          <button
            type="button"
            className="rounded px-1.5 py-0.5 text-link hover:bg-surface2"
            onClick={() => {
              setAt(null);
            }}
          >
            {t('allFiles')}
          </button>
          {crumbs.map((p) => (
            <span key={p.id} className="flex items-center gap-1">
              <ChevronRight className="size-4 text-muted rtl:rotate-180" aria-hidden />
              <button
                type="button"
                className="rounded px-1.5 py-0.5 text-link hover:bg-surface2"
                onClick={() => {
                  setAt(p.id);
                }}
                dir="auto"
              >
                {p.name}
              </button>
            </span>
          ))}
        </nav>
        <div className="max-h-72 min-h-32 overflow-y-auto rounded-lg border border-line">
          {list.isPending ? (
            <Spinner label={t('loading')} />
          ) : list.error ? (
            <ProblemNote error={list.error} />
          ) : list.data.folders.filter((f) => f.id !== exclude).length === 0 ? (
            <p className="p-4 text-center text-sm text-muted">{t('noSubfolders')}</p>
          ) : (
            <ul>
              {list.data.folders
                .filter((f) => f.id !== exclude)
                .map((f) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-3 px-3 py-2 text-start hover:bg-surface2"
                      onClick={() => {
                        setAt(f.id);
                      }}
                    >
                      <Folder className="size-5 fill-primary/20 text-primary" aria-hidden />
                      <span className="flex-1 truncate" dir="auto">
                        {f.name}
                      </span>
                      <ChevronRight className="size-4 text-muted rtl:rotate-180" aria-hidden />
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </div>
        <ProblemNote error={move.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button
            busy={move.isPending}
            disabled={at === start}
            onClick={() => {
              move.mutate();
            }}
          >
            {t('moveHere')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function ConfirmDelete({
  title,
  body,
  path,
  onClose,
}: {
  title: string;
  body: string;
  path: string;
  onClose: () => void;
}) {
  const t = useTranslations('files');
  const tc = useTranslations('common');
  const refresh = useRefresh();
  const del = useMutation({
    mutationFn: () => api(path, { method: 'DELETE' }),
    onSuccess: () => {
      void refresh();
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={title}
      description={body}
    >
      <ProblemNote error={del.error} />
      <div className="mt-2 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          {tc('cancel')}
        </Button>
        <Button
          variant="danger"
          busy={del.isPending}
          onClick={() => {
            del.mutate();
          }}
        >
          {t('delete')}
        </Button>
      </div>
    </Dialog>
  );
}

function ShareInside({ file, onClose }: { file: LibraryFileView; onClose: () => void }) {
  const t = useTranslations('files');
  const locale = useLocale();
  const [caption, setCaption] = useState('');
  return (
    <PickChatsDialog
      title={t('shareInsideTitle')}
      actionLabel={t('send')}
      onClose={onClose}
      doneText={(count) => t('sent', { count })}
      preview={
        <div className="flex items-center gap-3 rounded-lg bg-surface2 px-3 py-2 text-sm">
          <KindIcon mime={file.mimeType} className="text-link" />
          <span className="min-w-0 flex-1 truncate" dir="auto">
            {file.name}
          </span>
          <span className="text-muted">{formatSize(file.size, locale)}</span>
        </div>
      }
      send={(conversationIds, clientId) =>
        api<ForwardResult>(`/library/files/${file.id}/send`, {
          body: {
            conversationIds,
            clientId,
            ...(caption.trim() ? { caption: caption.trim() } : {}),
          },
        })
      }
    >
      {file.mimeType.startsWith('audio/') ? null : (
        <Field label={t('caption')}>
          {(p) => (
            <Input
              {...p}
              value={caption}
              maxLength={1024}
              dir="auto"
              placeholder={t('captionPlaceholder')}
              onChange={(e) => {
                setCaption(e.target.value);
              }}
            />
          )}
        </Field>
      )}
    </PickChatsDialog>
  );
}

function PreviewDialog({
  file,
  onClose,
  onShareOutside,
}: {
  file: LibraryFileView;
  onClose: () => void;
  onShareOutside: () => void;
}) {
  const t = useTranslations('files');
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={file.name}
    >
      <div className="flex flex-col gap-3">
        <img
          src={contentUrl(file.id)}
          alt={file.name}
          className="max-h-[60dvh] w-full rounded-lg bg-surface2 object-contain"
        />
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              download(file);
            }}
          >
            <Download className="size-4" aria-hidden />
            {t('download')}
          </Button>
          <Button variant="secondary" onClick={onShareOutside}>
            <Share2 className="size-4" aria-hidden />
            {t('shareOutside')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Second tap for the share sheet, when the download outlasted the first tap. */
function ShareReady({ file, onClose }: { file: File; onClose: () => void }) {
  const t = useTranslations('files');
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('shareReadyTitle')}
      description={t('shareReadyBody', { name: file.name })}
    >
      <div className="flex justify-end">
        <Button
          onClick={() => {
            void navigator.share({ files: [file], title: file.name }).catch(() => undefined);
            onClose();
          }}
        >
          <Share2 className="size-4" aria-hidden />
          {t('shareOutside')}
        </Button>
      </div>
    </Dialog>
  );
}
