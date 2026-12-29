import { z } from 'zod';
import type { PermissionKey } from '../rbac/catalog.js';
import { sendTemplateSchema } from './templates.js';

/**
 * Connected apps (ADR 0072): an outside program, such as an AI assistant, works in the CRM with
 * an API key. A key acts as one member of staff and can never do more than that person may.
 */
export const API_ACCESS = [
  'leads:read',
  'leads:write',
  'chats:read',
  'messages:send',
  'social:read',
] as const;
export type ApiAccess = (typeof API_ACCESS)[number];

/**
 * The permissions each access needs. A request keeps only the acting person's grants for its
 * key's access, so a key without `leads:write` cannot change a lead even if the person can.
 */
export const API_ACCESS_PERMISSIONS: Record<ApiAccess, readonly PermissionKey[]> = {
  'leads:read': ['lead.read', 'conversation.read'],
  // lead.import is what lets someone give a lead to a colleague; no import route takes a key.
  'leads:write': ['lead.read', 'lead.update', 'lead.import', 'conversation.read'],
  'chats:read': ['conversation.read'],
  'messages:send': ['conversation.read', 'conversation.reply'],
  // The social media report only (ADR 0074): nothing under it can post, change or connect.
  'social:read': ['social_report.read'],
};

export function apiAccessPermissions(access: readonly string[]): Set<PermissionKey> {
  return new Set(
    API_ACCESS.filter((a) => access.includes(a)).flatMap((a) => API_ACCESS_PERMISSIONS[a]),
  );
}

/** Every key starts with this, so a leaked one is easy to recognise and search for. */
export const API_KEY_PREFIX = 'crmk_';

export const apiKeyInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  /** The member of staff the app works as. */
  actsAsUserId: z.uuid(),
  access: z
    .array(z.enum(API_ACCESS))
    .min(1)
    .max(API_ACCESS.length)
    .transform((v) => API_ACCESS.filter((a) => v.includes(a))),
});
export type ApiKeyInput = z.input<typeof apiKeyInputSchema>;

export interface ApiKeyView {
  id: string;
  name: string;
  /** The first characters, to tell keys apart; the key itself is never stored or shown again. */
  hint: string;
  access: ApiAccess[];
  actsAs: { id: string; name: string; active: boolean };
  createdAt: string;
  lastUsedAt: string | null;
}

export interface ApiKeySetup {
  /** What the other program needs as its base address. */
  baseUrl: string;
  keys: ApiKeyView[];
  staff: { id: string; name: string; role: string }[];
}

/** Returned once, when the key is made. */
export interface ApiKeyCreated {
  id: string;
  key: string;
}

/** Who a key is, for the other program's connection test. */
export interface ApiKeyIdentity {
  name: string;
  actsAs: string;
  access: ApiAccess[];
}

/** Opening a chat by phone number; without `channelId` the main WhatsApp number is used. */
export const externalStartChatSchema = z.object({
  phone: z.string().trim().max(32),
  name: z.string().trim().max(120).optional(),
  channelId: z.uuid().optional(),
});

/** An approved template as plain JSON (templates with a photo, video or PDF need the CRM). */
export const externalTemplateSchema = sendTemplateSchema;
