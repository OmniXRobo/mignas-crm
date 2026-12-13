import {
  appendAudit,
  decryptField,
  encryptField,
  type Keyring,
  type PrismaClient,
  recordAssignment,
} from '@flydesk/db';
import { SOCIAL_PAGE_FIELDS } from '@flydesk/social';
import { z } from 'zod';
import { countryOfPhone, emptyFacts } from '@flydesk/shared';
import { routeLead } from '../routing/engine.js';
import { autoAssignee } from '../whatsapp/assign.js';
import { resolveContact, type Tx } from '../whatsapp/contacts.js';

/**
 * Meta Instant Form leads (ADR 0041; docs/integrations/meta-lead-ads.md). The Page webhook only
 * names the lead (`leadgen` field: leadgen_id, page_id, form_id, ad_id, adgroup_id,
 * created_time); the worker then fetches the answers with the Page's token and opens a chat for
 * the lead on the form's WhatsApp number, held by the form's (or ad's) consultant.
 */

export const LEAD_PAGE_TOKEN_CONTEXT = 'lead_page.access_token';
export const LEAD_FIELDS_CONTEXT = 'lead.fields';
export const MAX_LEAD_ATTEMPTS = 8;

const leadgenValueSchema = z.looseObject({
  leadgen_id: z.union([z.string(), z.number()]).transform(String),
  page_id: z.union([z.string(), z.number()]).transform(String),
  form_id: z.union([z.string(), z.number()]).transform(String),
  ad_id: z.union([z.string(), z.number()]).transform(String).optional(),
  adgroup_id: z.union([z.string(), z.number()]).transform(String).optional(),
  created_time: z.number().optional(),
});

const pageWebhookSchema = z.looseObject({
  object: z.literal('page'),
  entry: z.array(
    z.looseObject({
      id: z.union([z.string(), z.number()]).transform(String),
      changes: z.array(z.looseObject({ field: z.string(), value: z.unknown() })).default([]),
    }),
  ),
});

/**
 * Files the `leadgen` changes of a Page webhook as pending leads. Safe to repeat: a lead is kept
 * once per organisation. Returns how many new leads it recorded and what it skipped.
 */
export async function ingestPageWebhook(
  prisma: PrismaClient,
  payload: unknown,
): Promise<{ leads: number; skipped: string[] }> {
  const out = { leads: 0, skipped: [] as string[] };
  const parsed = pageWebhookSchema.safeParse(payload);
  if (!parsed.success) {
    out.skipped.push('unreadable Page webhook');
    return out;
  }
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      if (change.field !== 'leadgen') {
        // Comments (feed) belong to the social inbox (ADR 0047).
        if (!SOCIAL_PAGE_FIELDS.has(change.field))
          out.skipped.push(`Page field ${change.field} is not handled`);
        continue;
      }
      const v = leadgenValueSchema.safeParse(change.value);
      if (!v.success) {
        out.skipped.push('unreadable leadgen value');
        continue;
      }
      const pages = await prisma.leadPage.findMany({
        where: { pageId: v.data.page_id, enabled: true },
      });
      if (!pages.length) {
        out.skipped.push(`Page ${v.data.page_id} is not connected`);
        continue;
      }
      for (const page of pages) {
        await prisma.$transaction(async (tx) => {
          await tx.leadForm.upsert({
            where: {
              organizationId_formId: {
                organizationId: page.organizationId,
                formId: v.data.form_id,
              },
            },
            create: {
              organizationId: page.organizationId,
              leadPageId: page.id,
              formId: v.data.form_id,
            },
            update: {},
          });
          const created = await tx.lead.createMany({
            data: {
              organizationId: page.organizationId,
              leadPageId: page.id,
              leadgenId: v.data.leadgen_id,
              formId: v.data.form_id,
              adId: v.data.ad_id ?? v.data.adgroup_id ?? null,
              submittedAt: v.data.created_time ? new Date(v.data.created_time * 1000) : new Date(),
            },
            skipDuplicates: true,
          });
          out.leads += created.count;
        });
      }
    }
  }
  return out;
}

export interface LeadDeps {
  prisma: PrismaClient;
  keyring: Keyring;
  graphBase: string;
  graphVersion: string;
  /** For tests. */
  fetch?: typeof fetch;
}

export interface LeadAnswer {
  name: string;
  values: string[];
}

const leadResponseSchema = z.looseObject({
  id: z.string().optional(),
  ad_id: z.string().optional(),
  form_id: z.string().optional(),
  created_time: z.string().optional(),
  field_data: z
    .array(z.looseObject({ name: z.string(), values: z.array(z.string()).default([]) }))
    .default([]),
});

/** Picks the person's name, phone and email out of a form's answers. */
export function leadContact(answers: LeadAnswer[]): {
  name: string | null;
  phone: string | null;
  email: string | null;
} {
  const first = (test: (n: string) => boolean) =>
    answers
      .find((a) => test(a.name.toLowerCase()))
      ?.values.find((v) => v.trim())
      ?.trim() ?? null;
  const full = first((n) => n === 'full_name' || n === 'name');
  const parts = [first((n) => n === 'first_name'), first((n) => n === 'last_name')].filter(Boolean);
  return {
    name: full ?? (parts.length ? parts.join(' ') : null),
    phone: first((n) => n.includes('phone') || n.includes('whatsapp') || n === 'mobile'),
    email: first((n) => n.includes('email')),
  };
}

/** The service the person chose on the form, from a question about the service or interest. */
export function leadService(answers: LeadAnswer[]): string | null {
  const a = answers.find((x) => /service|interest|product|program/i.test(x.name));
  return a?.values.find((v) => v.trim())?.trim() ?? null;
}

/** Digits of a phone number with its country code, or null (as WhatsApp ids are written). */
function waId(phone: string): string | null {
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, '');
  const intl = trimmed.startsWith('+') || trimmed.startsWith('00');
  const d = trimmed.startsWith('00') ? digits.slice(2) : digits;
  return intl && d.length >= 8 && d.length <= 15 ? d : null;
}

export interface LeadSweepResult {
  filed: number;
  failed: number;
  retrying: number;
}

/** Fetches and files pending leads, oldest first. */
export async function fileLeads(deps: LeadDeps, batch = 10): Promise<LeadSweepResult> {
  const result: LeadSweepResult = { filed: 0, failed: 0, retrying: 0 };
  const rows = await deps.prisma.lead.findMany({
    where: {
      status: 'pending',
      attempts: { lt: MAX_LEAD_ATTEMPTS },
      // Each failed try waits a little longer before the next.
      OR: [{ attempts: 0 }, { updatedAt: { lt: new Date(Date.now() - 30_000) } }],
    },
    orderBy: { createdAt: 'asc' },
    take: batch,
    select: { id: true },
  });
  for (const r of rows) result[await fileOne(deps, r.id)]++;
  return result;
}

async function fileOne(deps: LeadDeps, id: string): Promise<'filed' | 'failed' | 'retrying'> {
  const { prisma } = deps;
  const lead = await prisma.lead.findUniqueOrThrow({
    where: { id },
    include: { page: true },
  });
  const fail = async (error: string, retryable: boolean) => {
    const final = !retryable || lead.attempts + 1 >= MAX_LEAD_ATTEMPTS;
    await prisma.lead.update({
      where: { id },
      data: {
        attempts: { increment: 1 },
        lastError: error.slice(0, 500),
        ...(final ? { status: 'failed' } : {}),
      },
    });
    return final ? ('failed' as const) : ('retrying' as const);
  };
  if (!lead.page.accessTokenEnc || !lead.page.enabled)
    return fail('The Facebook Page is not connected.', false);
  const token = decryptField(deps.keyring, lead.page.accessTokenEnc, LEAD_PAGE_TOKEN_CONTEXT);
  const q = new URLSearchParams({ fields: 'created_time,id,ad_id,form_id,field_data' });
  const url = `${deps.graphBase.replace(/\/$/, '')}/${deps.graphVersion}/${lead.leadgenId}?${q.toString()}`;
  let json: unknown;
  try {
    const res = await (deps.fetch ?? fetch)(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    json = await res.json().catch(() => null);
    if (!res.ok) {
      const msg =
        (json as { error?: { message?: string } } | null)?.error?.message ??
        `Meta answered ${String(res.status)}`;
      // A bad token or missing permission does not fix itself; anything else is tried again.
      return await fail(msg, res.status >= 500 || res.status === 429);
    }
  } catch (e) {
    return fail(`Could not reach Meta: ${String(e)}`, true);
  }
  const parsed = leadResponseSchema.safeParse(json);
  if (!parsed.success) return fail('Meta sent an unreadable lead.', false);
  const answers: LeadAnswer[] = parsed.data.field_data.map((f) => ({
    name: f.name,
    values: f.values,
  }));
  const who = leadContact(answers);
  const phone = who.phone ? waId(who.phone) : null;

  await prisma.$transaction(
    async (tx) => {
      const form = await tx.leadForm.findUniqueOrThrow({
        where: {
          organizationId_formId: { organizationId: lead.organizationId, formId: lead.formId },
        },
      });
      const filed = {
        status: 'filed',
        attempts: { increment: 1 },
        lastError: null as string | null,
        fieldsEnc: Buffer.from(
          encryptField(deps.keyring, JSON.stringify(answers), LEAD_FIELDS_CONTEXT),
        ),
        adId: lead.adId ?? parsed.data.ad_id ?? null,
        filedAt: new Date(),
      };
      await tx.leadForm.update({
        where: { id: form.id },
        data: {
          leadCount: { increment: 1 },
          lastLeadAt: lead.submittedAt,
        },
      });
      const account = await tx.channelAccount.findFirst({
        where: {
          organizationId: lead.organizationId,
          enabled: true,
          accessTokenEnc: { not: null },
          phoneNumberId: { not: null },
          onBusinessApp: false,
          ...(form.channelAccountId ? { id: form.channelAccountId } : {}),
        },
        orderBy: { createdAt: 'asc' },
      });
      if (!phone || !account) {
        await tx.lead.update({
          where: { id },
          data: {
            ...filed,
            lastError: !phone
              ? 'The form has no phone number with a country code, so no chat was opened.'
              : 'No WhatsApp number is connected, so no chat was opened.',
          },
        });
        await audit(tx, lead.organizationId, id, null);
        return;
      }
      // The same lock the webhook filing and "new chat" take for this number.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${account.phoneNumberId ?? ''}))::text AS locked`;
      const known = await tx.contactIdentity.findFirst({
        where: { organizationId: lead.organizationId, channel: 'whatsapp', waId: phone },
        select: { id: true },
      });
      const contactId = await resolveContact(tx, account, {
        bsuid: undefined,
        parentBsuid: undefined,
        waId: phone,
        username: undefined,
        profileName: undefined,
      });
      if (!known && who.name)
        await tx.contact.update({ where: { id: contactId }, data: { displayName: who.name } });
      const now = new Date();
      const preview = `Lead form: ${form.name ?? form.formId}`;
      let conv = await tx.conversation.findUnique({
        where: { channelAccountId_contactId: { channelAccountId: account.id, contactId } },
      });
      conv ??= await tx.conversation.create({
        data: {
          organizationId: account.organizationId,
          branchId: account.branchId,
          channelAccountId: account.id,
          contactId,
          departmentId: account.departmentId,
          lastMessageAt: now,
          lastMessagePreview: preview,
        },
      });
      // Lead automation (ADR 0052), when the business has switched it on.
      const routed = await routeLead(tx, {
        organizationId: lead.organizationId,
        source: 'meta_lead_form',
        sourceRef: `leadgen:${lead.leadgenId}`,
        facts: {
          ...emptyFacts('meta_lead_form'),
          adId: filed.adId,
          formId: lead.formId,
          formName: form.name,
          channelAccountId: account.id,
          country: countryOfPhone(phone),
          service: leadService(answers),
          existingCustomer: Boolean(known),
        },
        contactId,
        conversationId: conv.id,
        channelAccountId: account.id,
        currentOwnerId: conv.assigneeId,
        phoneDigits: phone,
        email: who.email,
        details: { name: who.name, email: who.email },
        keyring: deps.keyring,
      });
      if (routed) {
        const fresh = await tx.conversation.findUniqueOrThrow({ where: { id: conv.id } });
        await tx.conversation.update({
          where: { id: conv.id },
          data: { status: 'open', lastMessageAt: now, lastMessagePreview: preview },
        });
        await tx.lead.update({
          where: { id },
          data: { ...filed, contactId, conversationId: conv.id, assigneeId: fresh.assigneeId },
        });
        await audit(tx, lead.organizationId, id, conv.id);
        return;
      }
      // Form's people first, then the ad's (ADR 0028), then the number's own list (ADR 0027).
      let people = form.assignUserIds;
      if (!people.length && filed.adId) {
        const ad = await tx.adSource.findFirst({
          where: { organizationId: lead.organizationId, sourceId: filed.adId },
          orderBy: { lastSeenAt: 'desc' },
        });
        people = ad?.assignUserIds ?? [];
      }
      const next = await autoAssignee(tx, account, conv.assigneeId, people);
      const assigneeId = next === undefined ? conv.assigneeId : next;
      await tx.conversation.update({
        where: { id: conv.id },
        data: {
          assigneeId,
          status: 'open',
          lastMessageAt: now,
          lastMessagePreview: preview,
        },
      });
      if (assigneeId !== conv.assigneeId)
        await recordAssignment(tx, {
          organizationId: account.organizationId,
          conversationId: conv.id,
          from: conv.assigneeId,
          to: assigneeId,
          by: null,
          method: 'auto_lead',
        });
      await tx.lead.update({
        where: { id },
        data: { ...filed, contactId, conversationId: conv.id, assigneeId },
      });
      await audit(tx, lead.organizationId, id, conv.id);
    },
    { timeout: 30_000 },
  );
  return 'filed';
}

async function audit(
  tx: Tx,
  organizationId: string,
  leadId: string,
  conversationId: string | null,
): Promise<void> {
  await appendAudit(tx, {
    organizationId,
    action: 'lead.received',
    actorId: null,
    entityType: 'lead',
    entityId: leadId,
    metadata: { conversationId },
  });
}
