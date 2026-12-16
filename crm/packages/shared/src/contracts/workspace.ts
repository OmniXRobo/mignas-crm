import { z } from 'zod';
import { patchShape } from './patch.js';

/**
 * The consultant workspace (ADR 0062): handing a chat or lead to a colleague, My Leads,
 * follow-ups and tasks, the bell, and My WhatsApp.
 */

// ───────────── Assign to Colleague ─────────────

export const transferSchema = z.object({
  toUserId: z.uuid(),
  /** Optional note for the colleague; kept on the chat as an internal note. */
  note: z.string().trim().max(1000).default(''),
});
export type TransferInput = z.infer<typeof transferSchema>;

/** A colleague a consultant may hand work to (active staff, never the hidden Founder). */
export interface ColleagueOption {
  id: string;
  name: string;
  department: string | null;
}

export interface TransferResult {
  /** The chat the colleague now holds (on a consultant's own number: the main-number chat). */
  conversationId: string | null;
  toUser: { id: string; name: string };
}

// ───────────── My Leads ─────────────

export const MY_LEAD_FILTERS = ['open', 'all', 'waiting', 'answered'] as const;
export const myLeadQuerySchema = z.object({
  filter: z.enum(MY_LEAD_FILTERS).default('open'),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
});

export interface MyLeadView {
  id: string;
  source: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  message: string | null;
  campaignName: string | null;
  adName: string | null;
  priority: string | null;
  receivedAt: string;
  assignedAt: string | null;
  /** When the consultant first answered; null: still waiting for an answer. */
  firstResponseAt: string | null;
  conversationId: string | null;
  contactId: string | null;
  /** The client's status (ADR 0037) when the lead has a contact. */
  clientStatus: { id: string; name: string; color: string } | null;
  /** Open follow-ups for this lead's client. */
  openFollowUps: number;
}

export interface LeadTransferEventView {
  id: string;
  from: string | null;
  to: string | null;
  by: string | null;
  method: string;
  reason: string | null;
  at: string;
}

// ───────────── Follow-ups and tasks ─────────────

export const TASK_KINDS = ['follow_up', 'task'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
export const TASK_STATUSES = ['open', 'done', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ['low', 'normal', 'high'] as const;

export const taskInputSchema = z.object({
  kind: z.enum(TASK_KINDS),
  title: z.string().trim().min(1, 'Write what needs doing.').max(200),
  notes: z.string().trim().max(2000).nullable().default(null),
  dueAt: z.iso.datetime({ offset: true }).nullable().default(null),
  priority: z.enum(TASK_PRIORITIES).default('normal'),
  /** Someone else (managers only); empty: yourself. */
  assigneeId: z.uuid().nullable().default(null),
  conversationId: z.uuid().nullable().default(null),
  leadIntakeId: z.uuid().nullable().default(null),
});
export type TaskInput = z.infer<typeof taskInputSchema>;

export const taskUpdateSchema = z
  .object(
    patchShape(
      taskInputSchema.omit({ kind: true, conversationId: true, leadIntakeId: true }).shape,
    ),
  )
  .extend({
    status: z.enum(TASK_STATUSES).optional(),
    version: z.number().int().min(1),
  });

export const taskQuerySchema = z.object({
  kind: z.enum(TASK_KINDS).optional(),
  /** open (default), overdue, today, upcoming, done. */
  view: z.enum(['open', 'overdue', 'today', 'upcoming', 'done']).default('open'),
  /** Managers: one colleague's. */
  assigneeId: z.uuid().optional(),
  conversationId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
});

export interface TaskView {
  id: string;
  kind: TaskKind;
  title: string;
  notes: string | null;
  dueAt: string | null;
  status: TaskStatus;
  priority: (typeof TASK_PRIORITIES)[number];
  overdue: boolean;
  assignee: { id: string; name: string };
  contact: { id: string; name: string } | null;
  conversationId: string | null;
  leadIntakeId: string | null;
  completedAt: string | null;
  createdAt: string;
  version: number;
  can: { edit: boolean };
}

export interface TaskCounts {
  overdue: number;
  today: number;
  open: number;
}

// ───────────── The bell ─────────────

export interface NoticeView {
  id: string;
  kind: string;
  title: string;
  body: string;
  url: string;
  read: boolean;
  createdAt: string;
}

export interface NoticeList {
  unread: number;
  notices: NoticeView[];
}

// ───────────── My WhatsApp ─────────────

/** A consultant's own WhatsApp Business number, in words a consultant reads. */
export type MyWhatsAppStatus = 'connected' | 'synchronizing' | 'disconnected' | 'error';

export interface MyWhatsAppNumber {
  id: string;
  name: string;
  displayPhone: string | null;
  status: MyWhatsAppStatus;
  /** Why it is disconnected or in error, in plain words. */
  problem: string | null;
  linkedAt: string | null;
  /** 0–100 while past chats are copied; 100 when done. */
  historyProgress: number | null;
  contactsSynced: boolean;
  /** Contacts or chat history can still be asked for again (within 24 hours of connecting). */
  canSync: boolean;
  lastCheckAt: string | null;
  lastMessageAt: string | null;
  chats: number;
  unread: number;
}

export interface MyWhatsAppView {
  /** Connecting is ready: the administrator saved the Meta app and its Embedded Signup setup. */
  signup: { appId: string; configId: string; graphVersion: string } | null;
  numbers: MyWhatsAppNumber[];
  /** The business's main WhatsApp numbers this person answers on. */
  mainNumbers: { id: string; name: string; displayPhone: string | null }[];
}

export const myWhatsAppConnectSchema = z.object({
  code: z.string().trim().min(10).max(2000),
  wabaId: z
    .string()
    .trim()
    .regex(/^\d{5,30}$/),
  phoneNumberId: z
    .string()
    .trim()
    .regex(/^\d{5,30}$/),
  /** Defaults to "<name>'s WhatsApp". */
  name: z.string().trim().max(80).optional(),
});
export type MyWhatsAppConnectInput = z.infer<typeof myWhatsAppConnectSchema>;

/** Every consultant's number, for Admins and managers (conversation.assign). */
export interface TeamWhatsAppRow extends MyWhatsAppNumber {
  owner: { id: string; name: string } | null;
  /** Chats where the customer wrote last (waiting for an answer). */
  awaitingReply: number;
  /** Messages sent from the CRM or the phone in the last 7 days. */
  sent7d: number;
  /** Messages received in the last 7 days. */
  received7d: number;
}
