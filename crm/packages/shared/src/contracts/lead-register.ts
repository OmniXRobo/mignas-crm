import { z } from 'zod';
import type { LabelColor } from './inbox.js';

/**
 * Lead register (ADR 0067): importing a business's existing spreadsheet of leads for one
 * consultant, the same nine columns for export and the blank template, and the register's
 * statuses. Column names, statuses and client details are configuration that matches the
 * business's own register; nothing here is tied to one company's data.
 */

// ───────────── Columns ─────────────

export const REGISTER_COLUMNS = [
  'date',
  'name',
  'mobile',
  'email',
  'currentBusiness',
  'experience',
  'budget',
  'interest',
  'status',
] as const;
export type RegisterColumn = (typeof REGISTER_COLUMNS)[number];

/** The register's own headings, in order: the template and the export use exactly these. */
export const REGISTER_HEADINGS: Record<RegisterColumn, string> = {
  date: 'Date',
  name: 'Name',
  mobile: 'Mobile Number',
  email: 'Email',
  currentBusiness: 'Current Business',
  experience: 'Relevant Experience',
  budget: 'Budget (AED)',
  interest: 'Investment Interest',
  status: 'Status',
};

/** Other headings people use for the same column (compared after `normalizeKey`). */
const HEADING_ALIASES: Record<RegisterColumn, string[]> = {
  date: ['date', 'lead date', 'enquiry date', 'inquiry date', 'created', 'date added', 'التاريخ'],
  name: [
    'name',
    'full name',
    'customer name',
    'client name',
    'lead name',
    'investor name',
    'الاسم',
  ],
  mobile: [
    'mobile number',
    'mobile',
    'mobile no',
    'phone',
    'phone number',
    'contact number',
    'whatsapp',
    'whatsapp number',
    'tel',
    'telephone',
    'رقم الجوال',
    'الجوال',
    'الهاتف',
  ],
  email: ['email', 'e mail', 'email address', 'mail', 'البريد الإلكتروني'],
  currentBusiness: ['current business', 'business', 'current occupation', 'occupation'],
  experience: ['relevant experience', 'experience', 'background'],
  budget: ['budget aed', 'budget', 'investment budget', 'budget in aed', 'الميزانية'],
  interest: [
    'investment interest',
    'interest',
    'interested in',
    'business interested in',
    'investment',
  ],
  status: ['status', 'lead status', 'stage', 'الحالة'],
};

/** Lower case, punctuation and repeated spaces removed: "Budget (AED)" → "budget aed". */
export function normalizeKey(v: string): string {
  return v
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Which file column holds each register column (index in the file's headings, or null). */
export type ColumnMapping = Record<RegisterColumn, number | null>;

/** Matches the file's headings to the register's columns; each heading is used once. */
export function matchColumns(headings: readonly string[]): ColumnMapping {
  const keys = headings.map(normalizeKey);
  const used = new Set<number>();
  const out = Object.fromEntries(REGISTER_COLUMNS.map((c) => [c, null])) as ColumnMapping;
  // Exact register headings first, then each column's other names in order of preference.
  for (const pass of ['own', 'alias'] as const)
    for (const col of REGISTER_COLUMNS) {
      if (out[col] !== null) continue;
      const names = pass === 'own' ? [normalizeKey(REGISTER_HEADINGS[col])] : HEADING_ALIASES[col];
      for (const name of names) {
        const i = keys.findIndex((k, idx) => k === name && !used.has(idx));
        if (i >= 0) {
          out[col] = i;
          used.add(i);
          break;
        }
      }
    }
  return out;
}

// ───────────── Statuses ─────────────

export interface RegisterStatus {
  name: string;
  color: LabelColor;
  /** Brokerage stage (ADR 0064) given to the status when it has to be added. */
  stage: 'open' | 'signed' | 'won' | 'lost';
  /** Names of an existing status that means the same, so it is reused instead (normalized). */
  same: string[];
}

export const REGISTER_STATUSES: readonly RegisterStatus[] = [
  {
    name: 'New',
    color: 'gray',
    stage: 'open',
    same: ['new', 'new enquiry', 'new inquiry', 'new lead'],
  },
  { name: 'Contacted', color: 'blue', stage: 'open', same: ['contacted'] },
  {
    name: 'Follow-up',
    color: 'amber',
    stage: 'open',
    same: ['follow up', 'followup', 'follow ups'],
  },
  { name: 'Qualified', color: 'teal', stage: 'open', same: ['qualified'] },
  {
    name: 'Viewing Scheduled',
    color: 'purple',
    stage: 'open',
    same: ['viewing scheduled', 'viewing booked', 'viewing'],
  },
  {
    name: 'Negotiating',
    color: 'orange',
    stage: 'open',
    same: ['negotiating', 'negotiation', 'in negotiation', 'offer and negotiation'],
  },
  {
    name: 'Closed Won',
    color: 'green',
    stage: 'won',
    same: ['closed won', 'won', 'deal closed', 'closed deal'],
  },
  { name: 'Closed Lost', color: 'red', stage: 'lost', same: ['closed lost', 'lost'] },
  { name: 'On Hold', color: 'gray', stage: 'open', same: ['on hold', 'hold', 'paused'] },
];

/** The register status a name means, if any ("closed-won", "Deal closed" → Closed Won). */
export function registerStatusFor(name: string): RegisterStatus | null {
  const k = normalizeKey(name);
  if (!k) return null;
  return REGISTER_STATUSES.find((s) => normalizeKey(s.name) === k || s.same.includes(k)) ?? null;
}

/**
 * The business's status for a register status: one with the same name, otherwise one that means
 * the same (e.g. the brokerage "Deal closed" for "Closed Won").
 */
export function existingStatusFor<T extends { name: string }>(
  reg: RegisterStatus,
  statuses: readonly T[],
): T | null {
  const own = normalizeKey(reg.name);
  return (
    statuses.find((s) => normalizeKey(s.name) === own) ??
    statuses.find((s) => reg.same.includes(normalizeKey(s.name))) ??
    null
  );
}

// ───────────── Client details ─────────────

/** Register columns kept as the business's client details (ADR 0044), reused by label. */
export const REGISTER_DETAILS = [
  {
    column: 'currentBusiness',
    label: 'Current business',
    onCard: false,
    same: ['current business'],
  },
  {
    column: 'experience',
    label: 'Relevant experience',
    onCard: false,
    same: ['relevant experience', 'experience'],
  },
  {
    column: 'interest',
    label: 'Investment interest',
    onCard: true,
    same: ['investment interest', 'business interested in', 'interested in'],
  },
] as const satisfies readonly {
  column: RegisterColumn;
  label: string;
  onCard: boolean;
  same: readonly string[];
}[];
export type RegisterDetailColumn = (typeof REGISTER_DETAILS)[number]['column'];

export function existingFieldFor<T extends { label: string }>(
  d: (typeof REGISTER_DETAILS)[number],
  fields: readonly T[],
): T | null {
  return fields.find((f) => (d.same as readonly string[]).includes(normalizeKey(f.label))) ?? null;
}

// ───────────── Values ─────────────

/**
 * Digits used to find the same person again: "+971 50 123 4567", "00971501234567" and, with
 * country code 971, "050 123 4567" all give "971501234567". Null when it cannot be a number.
 */
export function phoneKey(raw: string, countryCode: string | null): string | null {
  const t = raw.trim();
  if (!t) return null;
  let d = t.replace(/\D/g, '');
  if (t.startsWith('+')) {
    // already international
  } else if (d.startsWith('00')) d = d.slice(2);
  else if (countryCode && d.startsWith('0')) d = countryCode + d.replace(/^0+/, '');
  else if (countryCode && d.length <= 10 && !d.startsWith(countryCode)) d = countryCode + d;
  return d.length >= 8 && d.length <= 15 ? d : null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export function isEmail(v: string): boolean {
  return EMAIL.test(v.trim()) && v.trim().length <= 200;
}

/**
 * A budget in AED: "500000", "AED 500,000", "500k", "1.5M", "1,250,000.50". Null when blank;
 * undefined when it is not an amount.
 */
export function parseBudget(raw: string | number | null): number | null | undefined {
  if (raw === null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? raw : undefined;
  const t = raw
    .trim()
    .toLowerCase()
    .replace(/aed|dhs?|dirhams?|د\.?إ/g, '')
    .replace(/[,\s]/g, '');
  if (!t || t === '-' || t === '—') return null;
  const m = /^(\d+(?:\.\d+)?)(k|m|mn|million|thousand)?$/.exec(t);
  if (!m) return undefined;
  const n = Number(m[1]);
  const mult = m[2] === 'k' || m[2] === 'thousand' ? 1e3 : m[2] ? 1e6 : 1;
  return n * mult;
}

/** AED minor units (fils) for a budget, or null. */
export const budgetMinor = (aed: number | null): number | null =>
  aed === null ? null : Math.round(aed * 100);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** yyyy-mm-dd when valid. */
function ymd(y: number, m: number, d: number): string | undefined {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return undefined;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return undefined;
  return `${String(y)}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * The lead's own date: an Excel date serial, or "18/12/2026", "18-12-2026", "2026-12-18",
 * "18 Dec 2026", "Dec 18, 2026". Day first, as written in the UAE. Null when blank; undefined
 * when it is not a date.
 */
export function parseLeadDate(
  raw: string | number | null,
  opts: { date1904?: boolean } = {},
): string | null | undefined {
  if (raw === null) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 1) return undefined;
    // Excel's day 0 is 1899-12-30 (counting its 1900 leap-year bug), or 1904-01-01.
    const base = opts.date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    const dt = new Date(base + Math.floor(raw) * 86_400_000);
    return ymd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  const t = raw.trim();
  if (!t) return null;
  if (/^\d{5}(\.\d+)?$/.test(t)) return parseLeadDate(Number(t), opts);
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(t);
  if (m) return ymd(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:\s.*)?$/.exec(t);
  if (m) {
    const y = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
    return ymd(y, Number(m[2]), Number(m[1]));
  }
  m = /^(\d{1,2})[\s-]+([a-z]{3})[a-z]*\.?[\s-,]+(\d{2,4})$/i.exec(t);
  if (m) {
    const mon = MONTHS.indexOf((m[2] ?? '').toLowerCase()) + 1;
    const y = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
    return mon ? ymd(y, mon, Number(m[1])) : undefined;
  }
  m = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/i.exec(t);
  if (m) {
    const mon = MONTHS.indexOf((m[1] ?? '').toLowerCase()) + 1;
    return mon ? ymd(Number(m[3]), mon, Number(m[2])) : undefined;
  }
  return undefined;
}

// ───────────── Import ─────────────

export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_MAX_BYTES = 10 * 1024 * 1024;

/** What happens to a row that matches someone already in the CRM. */
export const DUPLICATE_ACTIONS = ['skip', 'update', 'separate'] as const;
export type DuplicateAction = (typeof DUPLICATE_ACTIONS)[number];

const mappingSchema = z.object(
  Object.fromEntries(
    REGISTER_COLUMNS.map((c) => [c, z.number().int().min(0).max(200).nullable()]),
  ) as Record<RegisterColumn, z.ZodNullable<z.ZodNumber>>,
);

export const importSettingsSchema = z.object({
  consultantId: z.uuid(),
  mapping: mappingSchema,
  /** Country code for numbers written without one, e.g. "971". */
  countryCode: z
    .string()
    .trim()
    .regex(/^\d{1,4}$/, 'Digits only, e.g. 971')
    .nullable()
    .default(null),
  /** A status the file uses that is not in the CRM → the status chosen for it (normalized key). */
  statusMap: z.record(z.string().max(120), z.uuid()).default({}),
});
export type ImportSettings = z.output<typeof importSettingsSchema>;

export const importCommitSchema = importSettingsSchema.extend({
  /** Row number → what to do with that duplicate; rows not listed are skipped. */
  actions: z.record(z.string().regex(/^\d+$/), z.enum(DUPLICATE_ACTIONS)).default({}),
  /** "Update" may also replace the existing lead's status (asked for explicitly). */
  replaceStatus: z.boolean().default(false),
});
export type ImportCommit = z.output<typeof importCommitSchema>;

export interface ConsultantOption {
  id: string;
  name: string;
  department: string | null;
}

export interface RegisterOptions {
  consultants: ConsultantOption[];
  statuses: { id: string; name: string; color: LabelColor; closed: boolean }[];
  /** Register statuses not in the CRM yet; added on the first import. */
  missingStatuses: string[];
  /** Register columns kept as client details: the field in the CRM, or null (added on import). */
  details: { column: RegisterDetailColumn; fieldId: string | null; label: string }[];
  /** Country code of the business's main WhatsApp number, for numbers written without one. */
  countryCode: string | null;
  can: { import: boolean; exportAll: boolean; export: boolean; history: boolean };
}

export interface UploadedImport {
  id: string;
  fileName: string;
  headings: string[];
  mapping: ColumnMapping;
  /** Rows with something in them (empty rows are left out). */
  rows: number;
  sample: string[][];
  /** This exact file was imported before. */
  importedBefore: { at: string; by: string | null; consultant: string | null } | null;
}

export const PREVIEW_STATES = ['ready', 'duplicate', 'invalid'] as const;
export type PreviewState = (typeof PREVIEW_STATES)[number];

export interface PreviewRow {
  row: number;
  state: PreviewState;
  name: string | null;
  mobile: string | null;
  email: string | null;
  leadDate: string | null;
  budget: number | null;
  status: string | null;
  interest: string | null;
  errors: string[];
  /** For duplicates: who already has them and what they match on. */
  existing: {
    contactName: string;
    consultant: string | null;
    status: string | null;
    on: 'mobile' | 'email';
    /** Matches an earlier row of this file, not the CRM. */
    inFile: number | null;
  } | null;
}

export interface ImportPreview {
  rows: PreviewRow[];
  counts: { total: number; ready: number; duplicate: number; invalid: number };
  /** Statuses in the file the CRM does not know (as written), to choose a status for. */
  unknownStatuses: string[];
  consultant: ConsultantOption;
}

export interface ImportSummary {
  id: string;
  fileName: string;
  uploadedBy: string | null;
  consultant: string | null;
  at: string;
  total: number;
  imported: number;
  updated: number;
  separate: number;
  duplicates: number;
  skipped: number;
  failed: number;
}

// ───────────── Leads list, details and edit ─────────────

export const LEAD_LIST_FILTERS = ['open', 'waiting', 'answered', 'all'] as const;

const optionalNumber = z.coerce.number().min(0).max(1e13).optional();

export const registerLeadQuerySchema = z.object({
  /** Only my own leads (My Leads), whatever else I may see. */
  mine: z.coerce.boolean().default(false),
  filter: z.enum(LEAD_LIST_FILTERS).default('all'),
  consultantId: z.uuid().optional(),
  /** A client status id, or "none". */
  statusId: z.union([z.uuid(), z.literal('none')]).optional(),
  /** Lead date (or the day it came in, when it has none), yyyy-mm-dd, inclusive. */
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  name: z.string().trim().max(100).optional(),
  mobile: z.string().trim().max(40).optional(),
  business: z.string().trim().max(100).optional(),
  interest: z.string().trim().max(100).optional(),
  budgetMin: optionalNumber,
  budgetMax: optionalNumber,
  followUpFrom: z.iso.date().optional(),
  followUpTo: z.iso.date().optional(),
  source: z.string().trim().max(40).optional(),
  importId: z.uuid().optional(),
  /** "none": only leads without a WhatsApp chat yet. */
  chat: z.enum(['none']).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
export type RegisterLeadQuery = z.output<typeof registerLeadQuerySchema>;

export interface RegisterLeadView {
  id: string;
  source: string;
  contactId: string | null;
  conversationId: string | null;
  name: string | null;
  mobile: string | null;
  email: string | null;
  leadDate: string | null;
  receivedAt: string;
  firstResponseAt: string | null;
  currentBusiness: string | null;
  experience: string | null;
  interest: string | null;
  /** AED. */
  budget: number | null;
  status: { id: string; name: string; color: LabelColor; closed: boolean } | null;
  consultant: { id: string; name: string } | null;
  nextFollowUpAt: string | null;
  openFollowUps: number;
  campaignName: string | null;
  /** Another lead of the same customer (a separate opportunity). */
  repeat: boolean;
  can: { edit: boolean; transfer: boolean };
}

export const registerLeadInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  mobile: z.string().trim().max(40).nullable().default(null),
  email: z
    .string()
    .trim()
    .max(200)
    .nullable()
    .default(null)
    .refine((v) => !v || isEmail(v), 'Type a valid email address.'),
  leadDate: z.iso.date().nullable().default(null),
  currentBusiness: z.string().trim().max(500).nullable().default(null),
  experience: z.string().trim().max(500).nullable().default(null),
  interest: z.string().trim().max(500).nullable().default(null),
  budget: z.number().min(0).max(1e11).nullable().default(null),
  statusId: z.uuid().nullable().default(null),
  /** Who gets it; yourself when left out. */
  consultantId: z.uuid().optional(),
  countryCode: z
    .string()
    .trim()
    .regex(/^\d{1,4}$/)
    .nullable()
    .default(null),
});

export const registerLeadPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    email: z
      .string()
      .trim()
      .max(200)
      .nullable()
      .optional()
      .refine((v) => !v || isEmail(v), 'Type a valid email address.'),
    leadDate: z.iso.date().nullable().optional(),
    currentBusiness: z.string().trim().max(500).nullable().optional(),
    experience: z.string().trim().max(500).nullable().optional(),
    interest: z.string().trim().max(500).nullable().optional(),
    budget: z.number().min(0).max(1e11).nullable().optional(),
    statusId: z.uuid().nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export type RegisterLeadPatch = z.output<typeof registerLeadPatchSchema>;

export interface RegisterActivityView {
  id: string;
  at: string;
  /** assigned: given or handed to someone; status: the client's status changed. */
  kind: 'assigned' | 'status';
  from: string | null;
  to: string | null;
  by: string | null;
  /** For assignments: import, transfer, auto, manual_override, escalation, manual… */
  method: string | null;
  reason: string | null;
}
