import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { LibraryFile, LibraryFolder, Prisma } from '@flydesk/db';
import type { StoredObject } from '@flydesk/inbox';
import {
  baseMime,
  type ForwardResult,
  LIBRARY_MAX_BYTES,
  type LibraryFileView,
  type LibraryFolderView,
  type LibraryListing,
  type libraryFilePatchSchema,
  type libraryFolderInputSchema,
  type libraryFolderPatchSchema,
  type librarySendSchema,
  type MessageContent,
  mediaKindFor,
  scopeFilter,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { cleanFileName, derivedId, InboxService } from '../inbox/inbox.service.js';
import { MediaService } from '../media/media.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const MAX_FOLDERS = 5000;
const SEARCH_LIMIT = 200;

interface Upload {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

/**
 * The team's shared Files page (ADR 0039): folders like on a computer, virus-scanned files kept
 * privately, previews, and sending a file into a client's chat on a CRM number. Everyone who can
 * read chats sees the library; those who can reply upload; managers see "managers only" folders
 * and may change anything. Deleting hides a file but keeps its bytes, because chats that received
 * it point at the same stored object.
 */
@Injectable()
export class LibraryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
    private readonly inbox: InboxService,
  ) {}

  private reader(actor: StaffActor): void {
    if (!scopeFilter(actor, 'conversation.read')) throw Problem.forbidden();
  }

  private writer(actor: StaffActor): void {
    if (!scopeFilter(actor, 'conversation.reply'))
      throw Problem.forbidden('You can look at files but not add or change them.');
  }

  private manager(actor: StaffActor): boolean {
    return scopeFilter(actor, 'conversation.assign') !== null;
  }

  /** Every live folder, with which ones the actor may not see (managers-only, or inside one). */
  private async tree(actor: StaffActor) {
    const rows = await this.prisma.db.libraryFolder.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      take: MAX_FOLDERS,
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const hidden = new Set<string>();
    if (!this.manager(actor)) {
      const restricted = (f: LibraryFolder): boolean => {
        for (let cur: LibraryFolder | undefined = f, n = 0; cur && n < 100; n++) {
          if (cur.managersOnly) return true;
          cur = cur.parentId ? byId.get(cur.parentId) : undefined;
        }
        return false;
      };
      for (const r of rows) if (restricted(r)) hidden.add(r.id);
    }
    return { byId, hidden };
  }

  private async folderFor(actor: StaffActor, id: string) {
    const t = await this.tree(actor);
    const f = t.byId.get(id);
    if (!f || t.hidden.has(id)) throw Problem.notFound();
    return { folder: f, ...t };
  }

  private async counts(ids: string[]) {
    if (!ids.length)
      return { folders: new Map<string, number>(), files: new Map<string, number>() };
    const [folders, files] = await Promise.all([
      this.prisma.db.libraryFolder.groupBy({
        by: ['parentId'],
        where: { parentId: { in: ids }, deletedAt: null },
        _count: { _all: true },
      }),
      this.prisma.db.libraryFile.groupBy({
        by: ['folderId'],
        where: { folderId: { in: ids }, deletedAt: null },
        _count: { _all: true },
      }),
    ]);
    return {
      folders: new Map(folders.map((c) => [c.parentId ?? '', c._count._all])),
      files: new Map(files.map((c) => [c.folderId ?? '', c._count._all])),
    };
  }

  private folderView(
    actor: StaffActor,
    f: LibraryFolder,
    c: { folders: Map<string, number>; files: Map<string, number> },
  ): LibraryFolderView {
    return {
      id: f.id,
      name: f.name,
      parentId: f.parentId,
      managersOnly: f.managersOnly,
      folders: c.folders.get(f.id) ?? 0,
      files: c.files.get(f.id) ?? 0,
      updatedAt: f.updatedAt.toISOString(),
      canEdit:
        scopeFilter(actor, 'conversation.reply') !== null &&
        (this.manager(actor) || f.createdBy === actor.userId),
    };
  }

  private fileView(actor: StaffActor, f: LibraryFile, names: Map<string, string>): LibraryFileView {
    return {
      id: f.id,
      name: f.name,
      folderId: f.folderId,
      mimeType: f.mimeType,
      size: f.size,
      sendable: mediaKindFor(f.mimeType, f.size).ok,
      createdBy: f.createdBy ? (names.get(f.createdBy) ?? null) : null,
      createdAt: f.createdAt.toISOString(),
      canEdit: this.canEditFile(actor, f),
    };
  }

  private canEditFile(actor: StaffActor, f: LibraryFile): boolean {
    return (
      scopeFilter(actor, 'conversation.reply') !== null &&
      (this.manager(actor) || f.createdBy === actor.userId)
    );
  }

  async list(actor: StaffActor, folderId?: string, search?: string): Promise<LibraryListing> {
    this.reader(actor);
    const t = await this.tree(actor);
    const visibleFolderIds = [...t.byId.keys()].filter((id) => !t.hidden.has(id));
    let folder: LibraryFolder | null = null;
    let folders: LibraryFolder[];
    let files: LibraryFile[];
    if (search) {
      folders = [...t.byId.values()]
        .filter((f) => !t.hidden.has(f.id) && f.name.toLowerCase().includes(search.toLowerCase()))
        .slice(0, SEARCH_LIMIT);
      files = await this.prisma.db.libraryFile.findMany({
        where: {
          organizationId: actor.organizationId,
          deletedAt: null,
          name: { contains: search, mode: 'insensitive' },
          OR: [{ folderId: null }, { folderId: { in: visibleFolderIds } }],
        },
        orderBy: { name: 'asc' },
        take: SEARCH_LIMIT,
      });
    } else {
      if (folderId) {
        folder = t.byId.get(folderId) ?? null;
        if (!folder || t.hidden.has(folderId)) throw Problem.notFound();
      }
      folders = [...t.byId.values()]
        .filter((f) => f.parentId === (folderId ?? null) && !t.hidden.has(f.id))
        .sort((a, b) => a.name.localeCompare(b.name));
      files = await this.prisma.db.libraryFile.findMany({
        where: {
          organizationId: actor.organizationId,
          deletedAt: null,
          folderId: folderId ?? null,
        },
        orderBy: { name: 'asc' },
        take: 2000,
      });
    }
    const c = await this.counts([...folders.map((f) => f.id), ...(folder ? [folder.id] : [])]);
    const names = await this.inbox.names(
      actor,
      files.map((f) => f.createdBy),
    );
    const path: { id: string; name: string }[] = [];
    for (let cur = folder, n = 0; cur && n < 100; n++) {
      path.unshift({ id: cur.id, name: cur.name });
      cur = cur.parentId ? (t.byId.get(cur.parentId) ?? null) : null;
    }
    return {
      folder: folder ? this.folderView(actor, folder, c) : null,
      path,
      folders: folders.map((f) => this.folderView(actor, f, c)),
      files: files.map((f) => this.fileView(actor, f, names)),
      can: {
        upload: scopeFilter(actor, 'conversation.reply') !== null,
        manageFolders: this.manager(actor),
      },
    };
  }

  private async nameFree(
    actor: StaffActor,
    parentId: string | null,
    name: string,
    except?: string,
  ): Promise<void> {
    const clash = await this.prisma.db.libraryFolder.count({
      where: {
        organizationId: actor.organizationId,
        parentId,
        deletedAt: null,
        name: { equals: name, mode: 'insensitive' },
        ...(except ? { id: { not: except } } : {}),
      },
    });
    if (clash)
      throw Problem.validation([
        { path: 'name', message: 'A folder with this name is here already.' },
      ]);
  }

  async createFolder(
    actor: StaffActor,
    input: z.output<typeof libraryFolderInputSchema>,
  ): Promise<{ id: string }> {
    this.writer(actor);
    if (input.managersOnly && !this.manager(actor))
      throw Problem.forbidden('Only managers can make a managers-only folder.');
    if (input.parentId) await this.folderFor(actor, input.parentId);
    await this.nameFree(actor, input.parentId, input.name);
    return this.prisma.db.$transaction(async (tx) => {
      const row = await tx.libraryFolder.create({
        data: {
          organizationId: actor.organizationId,
          parentId: input.parentId,
          name: input.name,
          managersOnly: input.managersOnly,
          createdBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'library.folder_created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'library_folder',
        entityId: row.id,
        metadata: { name: input.name, parentId: input.parentId, managersOnly: input.managersOnly },
      });
      return { id: row.id };
    });
  }

  async updateFolder(
    actor: StaffActor,
    id: string,
    input: z.output<typeof libraryFolderPatchSchema>,
  ): Promise<void> {
    this.writer(actor);
    const { folder, byId } = await this.folderFor(actor, id);
    if (!this.manager(actor) && folder.createdBy !== actor.userId)
      throw Problem.forbidden('Only managers or whoever made this folder can change it.');
    if (input.managersOnly !== undefined && !this.manager(actor))
      throw Problem.forbidden('Only managers can change who sees a folder.');
    const parentId = input.parentId === undefined ? folder.parentId : input.parentId;
    if (input.parentId) {
      await this.folderFor(actor, input.parentId);
      // A folder cannot go inside itself or one of its own sub-folders.
      for (let cur = byId.get(input.parentId), n = 0; cur && n < 100; n++) {
        if (cur.id === id)
          throw Problem.validation([
            { path: 'parentId', message: 'A folder cannot go inside itself.' },
          ]);
        cur = cur.parentId ? byId.get(cur.parentId) : undefined;
      }
    }
    const name = input.name ?? folder.name;
    if (input.name !== undefined || input.parentId !== undefined)
      await this.nameFree(actor, parentId, name, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.libraryFolder.update({
        where: { id },
        data: {
          name,
          parentId,
          ...(input.managersOnly !== undefined ? { managersOnly: input.managersOnly } : {}),
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'library.folder_updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'library_folder',
        entityId: id,
        diff: {
          name: { from: folder.name, to: name },
          parentId: { from: folder.parentId, to: parentId },
          managersOnly: {
            from: folder.managersOnly,
            to: input.managersOnly ?? folder.managersOnly,
          },
        },
      });
    });
  }

  /** Only an empty folder can be deleted, so nothing is ever lost by accident. */
  async deleteFolder(actor: StaffActor, id: string): Promise<void> {
    this.writer(actor);
    const { folder } = await this.folderFor(actor, id);
    if (!this.manager(actor) && folder.createdBy !== actor.userId)
      throw Problem.forbidden('Only managers or whoever made this folder can delete it.');
    const [subFolders, files] = await Promise.all([
      this.prisma.db.libraryFolder.count({ where: { parentId: id, deletedAt: null } }),
      this.prisma.db.libraryFile.count({ where: { folderId: id, deletedAt: null } }),
    ]);
    if (subFolders || files)
      throw Problem.conflict('Empty the folder first: move or delete what is inside.');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.libraryFolder.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'library.folder_deleted',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'library_folder',
        entityId: id,
        metadata: { name: folder.name },
      });
    });
  }

  async upload(
    actor: StaffActor,
    folderId: string | undefined,
    file: Upload,
  ): Promise<LibraryFileView> {
    this.writer(actor);
    this.media.storage();
    if (folderId) await this.folderFor(actor, folderId);
    if (file.size > LIBRARY_MAX_BYTES)
      throw Problem.validation([{ path: 'file', message: 'Files can be up to 100 MB.' }]);
    const bytes = new Uint8Array(file.buffer);
    await this.media.scan(bytes);
    const id = randomUUID();
    const mimeType = baseMime(file.mimetype || 'application/octet-stream');
    const name = cleanFileName(Buffer.from(file.originalname, 'latin1').toString('utf8'));
    const storageKey = `library/${actor.organizationId}/${id}`;
    await this.media.storage().put(storageKey, bytes, mimeType);
    const row = await this.prisma.db.$transaction(async (tx) => {
      const created = await tx.libraryFile.create({
        data: {
          id,
          organizationId: actor.organizationId,
          folderId: folderId ?? null,
          name,
          mimeType,
          size: bytes.byteLength,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          storageKey,
          createdBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'library.file_uploaded',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'library_file',
        entityId: id,
        metadata: { name, folderId: folderId ?? null, size: bytes.byteLength, mimeType },
      });
      return created;
    });
    return this.fileView(actor, row, new Map([[actor.userId, actor.displayName]]));
  }

  private async fileFor(actor: StaffActor, id: string): Promise<LibraryFile> {
    this.reader(actor);
    const f = await this.prisma.db.libraryFile.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!f) throw Problem.notFound();
    if (f.folderId) await this.folderFor(actor, f.folderId);
    return f;
  }

  async updateFile(
    actor: StaffActor,
    id: string,
    input: z.output<typeof libraryFilePatchSchema>,
  ): Promise<void> {
    this.writer(actor);
    const f = await this.fileFor(actor, id);
    if (!this.canEditFile(actor, f))
      throw Problem.forbidden('Only managers or whoever uploaded this file can change it.');
    if (input.folderId) await this.folderFor(actor, input.folderId);
    const data: Prisma.LibraryFileUpdateInput = {};
    if (input.name !== undefined) data.name = cleanFileName(input.name);
    if (input.folderId !== undefined)
      data.folder = input.folderId ? { connect: { id: input.folderId } } : { disconnect: true };
    await this.prisma.db.$transaction(async (tx) => {
      await tx.libraryFile.update({ where: { id }, data });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'library.file_updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'library_file',
        entityId: id,
        diff: {
          ...(input.name !== undefined ? { name: { from: f.name, to: data.name as string } } : {}),
          ...(input.folderId !== undefined
            ? { folderId: { from: f.folderId, to: input.folderId } }
            : {}),
        },
      });
    });
  }

  async deleteFile(actor: StaffActor, id: string): Promise<void> {
    this.writer(actor);
    const f = await this.fileFor(actor, id);
    if (!this.canEditFile(actor, f))
      throw Problem.forbidden('Only managers or whoever uploaded this file can delete it.');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.libraryFile.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'library.file_deleted',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'library_file',
        entityId: id,
        metadata: { name: f.name, folderId: f.folderId },
      });
    });
  }

  async content(
    actor: StaffActor,
    id: string,
    range: string | undefined,
  ): Promise<{ object: StoredObject; mimeType: string; fileName: string }> {
    const f = await this.fileFor(actor, id);
    const object = await this.media.storage().get(f.storageKey, range);
    return { object, mimeType: f.mimeType, fileName: f.name };
  }

  /** Sends the file into up to five chats on the CRM's own numbers ("Share inside"). */
  async send(
    actor: StaffActor,
    id: string,
    input: z.output<typeof librarySendSchema>,
  ): Promise<ForwardResult> {
    const f = await this.fileFor(actor, id);
    const check = mediaKindFor(f.mimeType, f.size);
    if (!check.ok)
      throw Problem.validation([
        {
          path: 'file',
          message:
            check.reason === 'size'
              ? 'This file is too large for WhatsApp.'
              : 'WhatsApp does not accept this type of file. Use Share outside, or send it as a PDF.',
        },
      ]);
    const kind = check.kind;
    const caption = kind === 'audio' ? undefined : input.caption || undefined;
    const content: MessageContent =
      kind === 'audio'
        ? { kind, mimeType: f.mimeType, fileName: f.name }
        : { kind, mimeType: f.mimeType, fileName: f.name, ...(caption ? { caption } : {}) };
    const results: ForwardResult['results'] = [];
    for (const conversationId of [...new Set(input.conversationIds)]) {
      try {
        const m = await this.inbox.send(
          actor,
          conversationId,
          derivedId(input.clientId, conversationId),
          undefined,
          {
            type: kind,
            content,
            file: { kind, mimeType: f.mimeType, fileName: f.name, storageKey: f.storageKey },
            payload: (mediaId) => ({
              id: mediaId,
              ...(caption ? { caption } : {}),
              ...(kind === 'document' ? { filename: f.name } : {}),
            }),
          },
        );
        results.push({
          conversationId,
          ok: m.status !== 'failed',
          error: m.status === 'failed' ? m.error : null,
        });
      } catch (e) {
        results.push({
          conversationId,
          ok: false,
          error:
            e instanceof Problem
              ? (e.detail ?? e.errors?.[0]?.message ?? e.title)
              : 'Could not send.',
        });
      }
    }
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'library.file_sent',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'library_file',
      entityId: id,
      metadata: {
        conversationIds: input.conversationIds,
        sent: results.filter((r) => r.ok).length,
      },
    });
    return results.length ? { results } : { results: [] };
  }
}
