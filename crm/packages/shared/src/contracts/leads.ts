import { z } from 'zod';

/** Meta Instant Form leads (ADR 0041). */

const metaId = z
  .string()
  .trim()
  .regex(/^\d{5,30}$/, 'Use the number Meta shows, digits only.');

export const leadPageInputSchema = z.object({
  pageId: metaId,
  /** A long-lived Page access token with leads_retrieval and pages_manage_metadata. */
  accessToken: z.string().trim().min(20).max(4000),
});

export const leadFormInputSchema = z.object({
  leadPageId: z.uuid(),
  formId: metaId,
  name: z.string().trim().min(1).max(120).optional(),
});

export const leadFormPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).nullable().optional(),
    channelAccountId: z.uuid().nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const leadListQuerySchema = z.object({
  formId: metaId.optional(),
  /** Leads submitted before this time (ISO), for "Load more". */
  before: z.iso.datetime().optional(),
});

export interface LeadPageView {
  id: string;
  pageId: string;
  name: string;
  enabled: boolean;
  subscribedAt: string | null;
}

export interface LeadFormView {
  id: string;
  leadPageId: string;
  pageName: string;
  formId: string;
  name: string | null;
  channelAccountId: string | null;
  userIds: string[];
  leadCount: number;
  lastLeadAt: string | null;
}

export interface LeadView {
  id: string;
  formId: string;
  formName: string | null;
  submittedAt: string;
  status: 'pending' | 'filed' | 'failed';
  /** Why no chat was opened, or why fetching failed. */
  note: string | null;
  name: string | null;
  phone: string | null;
  email: string | null;
  answers: { name: string; values: string[] }[];
  conversationId: string | null;
  assignee: { id: string; name: string } | null;
  /** Held by the hidden Founder, shown as "Management" (ADR 0015). */
  heldByManagement: boolean;
}

export interface LeadSetup {
  pages: LeadPageView[];
  forms: LeadFormView[];
  numbers: { id: string; name: string; displayPhone: string | null }[];
  can: { connectPages: boolean };
}
