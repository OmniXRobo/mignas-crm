import { z } from 'zod';

/** The team's shared Files page (ADR 0039). */

export const LIBRARY_MAX_BYTES = 100 * 1024 * 1024;

const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((v) => !/[\\/]/.test(v), 'A name cannot contain / or \\.');

export const libraryFolderInputSchema = z.object({
  name,
  parentId: z.uuid().nullable().default(null),
  managersOnly: z.boolean().default(false),
});
export type LibraryFolderInput = z.input<typeof libraryFolderInputSchema>;

export const libraryFolderPatchSchema = z
  .object({
    name: name.optional(),
    parentId: z.uuid().nullable().optional(),
    managersOnly: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const libraryFilePatchSchema = z
  .object({ name: name.optional(), folderId: z.uuid().nullable().optional() })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

/** Multipart fields sent with an upload. */
export const libraryUploadFieldsSchema = z.object({
  folderId: z.uuid().optional(),
});

export const libraryListQuerySchema = z.object({
  folderId: z.uuid().optional(),
  /** Searches file and folder names everywhere the viewer may look. */
  search: z.string().trim().min(1).max(100).optional(),
});

/** Send a file from the library into up to five chats on the CRM's WhatsApp numbers. */
export const librarySendSchema = z.object({
  conversationIds: z.array(z.uuid()).min(1).max(5),
  caption: z.string().trim().max(1024).optional(),
  clientId: z.uuid(),
});
export type LibrarySendRequest = z.input<typeof librarySendSchema>;

export interface LibraryFolderView {
  id: string;
  name: string;
  parentId: string | null;
  managersOnly: boolean;
  folders: number;
  files: number;
  updatedAt: string;
  /** May the viewer rename, move or delete it (they made it, or a manager). */
  canEdit: boolean;
}

export interface LibraryFileView {
  id: string;
  name: string;
  folderId: string | null;
  mimeType: string;
  size: number;
  /** Whether WhatsApp accepts it as a photo, video, audio or document (and so "Share" works). */
  sendable: boolean;
  createdBy: string | null;
  createdAt: string;
  /** May the viewer rename, move or delete it (their own upload, or a manager). */
  canEdit: boolean;
}

export interface LibraryListing {
  /** The open folder; null at the top level or for a search. */
  folder: LibraryFolderView | null;
  /** From the top level down to the open folder. */
  path: { id: string; name: string }[];
  folders: LibraryFolderView[];
  files: LibraryFileView[];
  can: { upload: boolean; manageFolders: boolean };
}
