import { z } from 'zod';

/**
 * The brokerage pipeline (ADR 0064). The business sits between a buyer and a seller: every client
 * status belongs to one stage, so reports can count signed clients and closed deals whatever the
 * statuses are called.
 */
export const PIPELINE_STAGES = ['open', 'signed', 'won', 'lost'] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

/** Won and lost end the client's journey: they are not counted as in progress. */
export function stageClosed(stage: PipelineStage): boolean {
  return stage === 'won' || stage === 'lost';
}

export function toStage(v: string | null | undefined): PipelineStage {
  return (PIPELINE_STAGES as readonly string[]).includes(v ?? '') ? (v as PipelineStage) : 'open';
}

/** Which side of the deal the client is on. */
export const DEAL_SIDES = ['buyer', 'seller', 'both'] as const;
export type DealSide = (typeof DEAL_SIDES)[number];

/** Largest amount in minor units we accept (well inside a JavaScript safe integer). */
export const MAX_DEAL_MINOR = 1_000_000_000_000_000;

const money = z.number().int().min(0).max(MAX_DEAL_MINOR);

/** The client's deal, set from the client's details; null clears a value. */
export const dealInputSchema = z.object({
  side: z.enum(DEAL_SIDES).nullable().optional(),
  /** Minor units (fils for AED). */
  valueMinor: money.nullable().optional(),
  currency: z
    .string()
    .trim()
    .regex(/^[A-Z]{3}$/, 'Use a three-letter currency code, e.g. AED.')
    .optional(),
  commissionMinor: money.nullable().optional(),
});
export type DealInput = z.input<typeof dealInputSchema>;

export interface DealView {
  side: DealSide | null;
  valueMinor: number | null;
  currency: string;
  commissionMinor: number | null;
}

/**
 * Statuses for a business brokerage, in order: from the first enquiry, through the signed
 * agreement and matching a buyer with a seller, to the closed deal. Managers add any of them that
 * are missing from Manage statuses; the `business-broker` profile seeds the same list.
 */
export const BROKERAGE_STATUSES: readonly {
  name: string;
  color: 'green' | 'blue' | 'amber' | 'red' | 'teal' | 'gray' | 'purple' | 'orange';
  stage: PipelineStage;
}[] = [
  { name: 'New enquiry', color: 'gray', stage: 'open' },
  { name: 'Contacted', color: 'blue', stage: 'open' },
  { name: 'Qualified', color: 'teal', stage: 'open' },
  { name: 'Meeting held', color: 'purple', stage: 'open' },
  { name: 'Agreement signed', color: 'amber', stage: 'signed' },
  { name: 'Matching buyer and seller', color: 'orange', stage: 'signed' },
  { name: 'Offer and negotiation', color: 'orange', stage: 'signed' },
  { name: 'Due diligence', color: 'purple', stage: 'signed' },
  { name: 'Sale contract', color: 'teal', stage: 'signed' },
  { name: 'Deal closed', color: 'green', stage: 'won' },
  { name: 'Lost', color: 'red', stage: 'lost' },
  { name: 'Not interested', color: 'gray', stage: 'lost' },
];

// ───────────── Consultant report ─────────────

export const REPORT_PERIODS = [
  'this_month',
  'last_month',
  'this_quarter',
  'this_year',
  'last_30_days',
  'custom',
] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

export const consultantReportQuerySchema = z
  .object({
    period: z.enum(REPORT_PERIODS).default('this_month'),
    /** For a custom period: first and last day, YYYY-MM-DD in the viewer's time zone. */
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    tz: z.string().max(64).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.period !== 'custom') return;
    if (!v.from || !v.to) {
      ctx.addIssue({ code: 'custom', path: ['from'], message: 'Choose the first and last day.' });
      return;
    }
    if (v.from > v.to)
      ctx.addIssue({ code: 'custom', path: ['to'], message: 'The last day is before the first.' });
  });
export type ConsultantReportQuery = z.input<typeof consultantReportQuerySchema>;

/** An amount per currency; deals in different currencies are never added together. */
export interface MoneyTotal {
  currency: string;
  minor: number;
}

export interface ConsultantRow {
  id: string;
  name: string;
  department: string | null;
  /** Leads given to them in the period (not counting repeats). */
  leadsReceived: number;
  /** Of those, leads they answered. */
  leadsAnswered: number;
  /** Median minutes from getting a lead to the first reply; null with none answered. */
  medianFirstReplyMin: number | null;
  /** Clients they hold now, per stage. */
  clients: Record<PipelineStage, number>;
  /** Clients they hold now, per status id ('none' for no status). */
  byStatus: Record<string, number>;
  /** Clients who reached a stage for the first time in the period, credited to them. */
  signedInPeriod: number;
  wonInPeriod: number;
  lostInPeriod: number;
  /** Deal value of the deals they closed in the period. */
  sales: MoneyTotal[];
  commission: MoneyTotal[];
  /** Deal value of their signed clients not closed yet. */
  pipelineValue: MoneyTotal[];
  /** Deals closed ÷ leads received in the period, 0–100; null without leads. */
  conversionPct: number | null;
}

export interface ConsultantReport {
  period: { key: ReportPeriod; from: string; to: string };
  statuses: {
    id: string;
    name: string;
    color: 'green' | 'blue' | 'amber' | 'red' | 'teal' | 'gray' | 'purple' | 'orange';
    stage: PipelineStage;
  }[];
  consultants: ConsultantRow[];
  totals: Omit<ConsultantRow, 'id' | 'name' | 'department'>;
  /** Deals closed in the period, newest first (at most 50). */
  recentDeals: {
    contactId: string;
    conversationId: string | null;
    name: string;
    side: DealSide | null;
    consultant: string | null;
    closedAt: string;
    value: MoneyTotal | null;
  }[];
  /** True when the viewer sees only their own row (a consultant). */
  ownOnly: boolean;
}
