import { z } from 'zod';
import { patchShape } from './patch.js';

/**
 * Intelligent lead assignment (ADR 0052): every new lead (WhatsApp chat, Meta lead form,
 * click-to-WhatsApp ad, website or API) is matched against the business's campaign mappings,
 * WhatsApp mappings and rules, in a configurable order, and handed to a consultant from an
 * assignment team by its distribution method. Nothing here is business-specific: departments,
 * teams, keywords and campaigns are all the business's own configuration.
 */

// ───────────── Lead facts ─────────────

export const LEAD_SOURCES = [
  'whatsapp',
  'click_to_whatsapp',
  'meta_lead_form',
  'facebook_ads',
  'instagram_ads',
  'website',
  'landing_page',
  'linkedin',
  'email',
  'manual',
  'import',
  'api',
  'other',
] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

/** Everything known about a new lead when it is routed. Missing facts are null. */
export interface LeadFacts {
  source: LeadSource;
  adAccountId: string | null;
  campaignId: string | null;
  campaignName: string | null;
  adsetId: string | null;
  adsetName: string | null;
  adId: string | null;
  adName: string | null;
  formId: string | null;
  formName: string | null;
  /** The receiving WhatsApp number (channel account id). */
  channelAccountId: string | null;
  /** Click-to-WhatsApp referral headline and body. */
  referralHeadline: string | null;
  referralBody: string | null;
  /** The customer's first message (WhatsApp), or the enquiry text. */
  message: string | null;
  /** ISO 3166 alpha-2 from the phone number, or given. */
  country: string | null;
  /** e.g. en, ar, hi. */
  language: string | null;
  /** The service the customer chose (form answer, button, website field). */
  service: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  /** A contact the CRM already had before this lead. */
  existingCustomer: boolean;
  /** Arrived inside the business's working hours. */
  inWorkingHours: boolean;
}

export const emptyFacts = (source: LeadSource): LeadFacts => ({
  source,
  adAccountId: null,
  campaignId: null,
  campaignName: null,
  adsetId: null,
  adsetName: null,
  adId: null,
  adName: null,
  formId: null,
  formName: null,
  channelAccountId: null,
  referralHeadline: null,
  referralBody: null,
  message: null,
  country: null,
  language: null,
  service: null,
  utmSource: null,
  utmMedium: null,
  utmCampaign: null,
  existingCustomer: false,
  inWorkingHours: true,
});

// ───────────── Conditions ─────────────

export const CONDITION_FIELDS = [
  'source',
  'ad_account_id',
  'campaign_id',
  'campaign_name',
  'adset_id',
  'adset_name',
  'ad_id',
  'ad_name',
  'form_id',
  'form_name',
  'whatsapp_number',
  'referral',
  'message',
  'country',
  'language',
  'service',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'existing_customer',
  'working_hours',
] as const;
export type ConditionField = (typeof CONDITION_FIELDS)[number];

/** Fields that hold Meta's stable identifiers: matched exactly, and ranked first (ADR 0052). */
export const ID_FIELDS: ReadonlySet<ConditionField> = new Set([
  'ad_account_id',
  'campaign_id',
  'adset_id',
  'ad_id',
  'form_id',
]);

export const CONDITION_OPERATORS = [
  'equals',
  'not_equals',
  'contains',
  'starts_with',
  'any_of',
  'contains_any',
  'is_true',
  'is_false',
  'exists',
] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

export const conditionSchema = z.object({
  field: z.enum(CONDITION_FIELDS),
  operator: z.enum(CONDITION_OPERATORS),
  /** One value, or several for any_of / contains_any (keywords). */
  values: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
});
export type Condition = z.output<typeof conditionSchema>;

export const conditionGroupSchema = z.object({
  match: z.enum(['all', 'any']).default('all'),
  conditions: z.array(conditionSchema).min(1, 'Add at least one condition.').max(30),
});
export type ConditionGroup = z.output<typeof conditionGroupSchema>;

function factValue(f: LeadFacts, field: ConditionField): string | boolean | null {
  switch (field) {
    case 'source':
      return f.source;
    case 'ad_account_id':
      return f.adAccountId?.replace(/^act_/, '') ?? null;
    case 'campaign_id':
      return f.campaignId;
    case 'campaign_name':
      return f.campaignName;
    case 'adset_id':
      return f.adsetId;
    case 'adset_name':
      return f.adsetName;
    case 'ad_id':
      return f.adId;
    case 'ad_name':
      return f.adName;
    case 'form_id':
      return f.formId;
    case 'form_name':
      return f.formName;
    case 'whatsapp_number':
      return f.channelAccountId;
    case 'referral':
      return [f.referralHeadline, f.referralBody].filter(Boolean).join('\n') || null;
    case 'message':
      return f.message;
    case 'country':
      return f.country;
    case 'language':
      return f.language;
    case 'service':
      return f.service;
    case 'utm_source':
      return f.utmSource;
    case 'utm_medium':
      return f.utmMedium;
    case 'utm_campaign':
      return f.utmCampaign;
    case 'existing_customer':
      return f.existingCustomer;
    case 'working_hours':
      return f.inWorkingHours;
  }
}

/** Lower case, accents and extra spaces removed: "  Dubai  JOB " → "dubai job". */
export function normalizeText(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Whole-word (or whole-phrase) keyword match, so "PR" does not match "price". */
export function containsKeyword(text: string, keyword: string): boolean {
  const t = ` ${normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const k = normalizeText(keyword)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!k) return false;
  return t.includes(` ${k} `);
}

export function conditionMatches(c: Condition, facts: LeadFacts): boolean {
  const raw = factValue(facts, c.field);
  if (c.operator === 'is_true') return raw === true;
  if (c.operator === 'is_false') return raw === false;
  if (c.operator === 'exists') return raw !== null && raw !== '' && raw !== false;
  if (raw === null || typeof raw === 'boolean') return c.operator === 'not_equals';
  const value = ID_FIELDS.has(c.field) ? raw.trim() : normalizeText(raw);
  const wanted = c.values.map((v) =>
    ID_FIELDS.has(c.field) ? v.trim().replace(/^act_/, '') : normalizeText(v),
  );
  const first = wanted[0] ?? '';
  switch (c.operator) {
    case 'equals':
      return value === first;
    case 'not_equals':
      return value !== first;
    case 'contains':
      return first.length > 0 && value.includes(first);
    case 'starts_with':
      return first.length > 0 && value.startsWith(first);
    case 'any_of':
      return wanted.includes(value);
    case 'contains_any':
      return c.values.some((k) => containsKeyword(raw, k));
  }
}

export function groupMatches(g: ConditionGroup, facts: LeadFacts): boolean {
  return g.match === 'all'
    ? g.conditions.every((c) => conditionMatches(c, facts))
    : g.conditions.some((c) => conditionMatches(c, facts));
}

// ───────────── Rules ─────────────

/**
 * Where a rule sits in the precedence (ADR 0052). The business can reorder the stages; the
 * default follows the specification.
 */
export const ROUTING_STAGES = [
  'existing_customer',
  'ad_id',
  'ad_name',
  'wa_referral',
  'wa_number',
  'keyword',
  'department',
  'default',
] as const;
export type RoutingStage = (typeof ROUTING_STAGES)[number];

export const RULE_KINDS = ['campaign', 'whatsapp', 'rule'] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/** The stage a rule falls in, from its kind and the fields it tests. */
export function stageOf(kind: RuleKind, g: ConditionGroup): RoutingStage {
  const fields = new Set(g.conditions.map((c) => c.field));
  if (kind === 'campaign') {
    return [...fields].some((f) => ID_FIELDS.has(f)) ? 'ad_id' : 'ad_name';
  }
  if (kind === 'whatsapp') {
    if (fields.has('referral')) return 'wa_referral';
    if (fields.has('message') || fields.has('service')) return 'keyword';
    return 'wa_number';
  }
  if ([...fields].some((f) => ID_FIELDS.has(f))) return 'ad_id';
  if (fields.has('campaign_name') || fields.has('ad_name') || fields.has('adset_name'))
    return 'ad_name';
  if (fields.has('referral')) return 'wa_referral';
  if (
    fields.has('message') ||
    fields.has('service') ||
    fields.has('country') ||
    fields.has('language')
  )
    return 'keyword';
  if (fields.has('whatsapp_number')) return 'wa_number';
  return 'department';
}

export const LEAD_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type LeadPriority = (typeof LEAD_PRIORITIES)[number];

export const ruleActionsSchema = z
  .object({
    departmentId: z.uuid().nullable().default(null),
    /** The assignment team the consultant comes from. */
    poolId: z.uuid().nullable().default(null),
    /** Direct assignment to one consultant (wins over the team). */
    userId: z.uuid().nullable().default(null),
    category: z.string().trim().max(80).nullable().default(null),
    priority: z.enum(LEAD_PRIORITIES).nullable().default(null),
    /** Chat labels to put on the lead's chat. */
    labelIds: z.array(z.uuid()).max(10).default([]),
    /** Client status to set (the business's own workflow stage). */
    statusId: z.uuid().nullable().default(null),
    /** People told about the new lead on their phones (besides the consultant). */
    notifyUserIds: z.array(z.uuid()).max(20).default([]),
    /** A follow-up appointment for the consultant this many minutes after assignment. */
    followUpMinutes: z.number().int().min(5).max(43_200).nullable().default(null),
  })
  .refine((a) => a.departmentId || a.poolId || a.userId || a.category || a.labelIds.length, {
    message: 'Choose what the rule does: a department, team, consultant, label or category.',
    path: ['poolId'],
  });
export type RuleActions = z.output<typeof ruleActionsSchema>;

export const routingRuleInputSchema = z.object({
  kind: z.enum(RULE_KINDS),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullable().default(null),
  enabled: z.boolean().default(false),
  /** Lower runs first inside its stage. */
  priority: z.number().int().min(0).max(10_000).default(100),
  conditions: conditionGroupSchema,
  actions: ruleActionsSchema,
});
export type RoutingRuleInput = z.input<typeof routingRuleInputSchema>;

export const routingRulePatchSchema = z.object({
  version: z.number().int().positive(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  enabled: z.boolean().optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
  conditions: conditionGroupSchema.optional(),
  actions: ruleActionsSchema.optional(),
});

export interface RoutingRuleView {
  id: string;
  kind: RuleKind;
  name: string;
  description: string | null;
  enabled: boolean;
  priority: number;
  stage: RoutingStage;
  conditions: ConditionGroup;
  actions: RuleActions;
  /** Leads this rule assigned, and when it last matched. */
  matchCount: number;
  lastMatchedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** Test a rule (or all active rules) against a sample lead before turning it on. */
export const routingTestSchema = z.object({
  ruleId: z.uuid().nullable().default(null),
  facts: z.object({
    source: z.enum(LEAD_SOURCES).default('whatsapp'),
    adAccountId: z.string().trim().max(60).nullable().default(null),
    campaignId: z.string().trim().max(60).nullable().default(null),
    campaignName: z.string().trim().max(300).nullable().default(null),
    adsetId: z.string().trim().max(60).nullable().default(null),
    adsetName: z.string().trim().max(300).nullable().default(null),
    adId: z.string().trim().max(60).nullable().default(null),
    adName: z.string().trim().max(300).nullable().default(null),
    formId: z.string().trim().max(60).nullable().default(null),
    formName: z.string().trim().max(300).nullable().default(null),
    channelAccountId: z.uuid().nullable().default(null),
    referralHeadline: z.string().trim().max(500).nullable().default(null),
    referralBody: z.string().trim().max(2000).nullable().default(null),
    message: z.string().trim().max(4000).nullable().default(null),
    country: z.string().trim().max(2).nullable().default(null),
    language: z.string().trim().max(10).nullable().default(null),
    service: z.string().trim().max(200).nullable().default(null),
    utmSource: z.string().trim().max(200).nullable().default(null),
    utmMedium: z.string().trim().max(200).nullable().default(null),
    utmCampaign: z.string().trim().max(200).nullable().default(null),
    existingCustomer: z.boolean().default(false),
    inWorkingHours: z.boolean().default(true),
  }),
});

export interface RoutingTestResult {
  /** The rule that would decide, or null (default team or unassigned queue). */
  rule: { id: string; name: string; stage: RoutingStage } | null;
  /** Every rule checked in order, and whether it matched. */
  trace: { id: string; name: string; stage: RoutingStage; matched: boolean; enabled: boolean }[];
  /** Who would get it now (nobody is assigned by a test). */
  wouldAssign: { userId: string; name: string } | null;
  reason: string;
}

// ───────────── Assignment teams (distribution) ─────────────

export const DISTRIBUTION_METHODS = [
  'direct',
  'round_robin',
  'weighted_round_robin',
  'least_workload',
  'skill_based',
] as const;
export type DistributionMethod = (typeof DISTRIBUTION_METHODS)[number];

export const poolMemberSchema = z.object({
  userId: z.uuid(),
  /** Weighted round robin: share of leads (relative). */
  weight: z.number().int().min(1).max(100).default(1),
  /** Most open leads at once; null = no limit. */
  capacity: z.number().int().min(1).max(10_000).nullable().default(null),
  languages: z.array(z.string().trim().min(2).max(10)).max(20).default([]),
  countries: z.array(z.string().trim().length(2)).max(60).default([]),
  services: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
});
export type PoolMember = z.output<typeof poolMemberSchema>;

export const poolInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  departmentId: z.uuid().nullable().default(null),
  method: z.enum(DISTRIBUTION_METHODS).default('round_robin'),
  members: z.array(poolMemberSchema).min(1, 'Add at least one consultant.').max(200),
  /** Skip people on leave today or not signed in to work (attendance). */
  onlyAvailable: z.boolean().default(true),
  /** Also require an open attendance sign-in. */
  requireSignedIn: z.boolean().default(false),
  enabled: z.boolean().default(true),
});

export const poolPatchSchema = z.object(patchShape(poolInputSchema.shape)).extend({
  version: z.number().int().positive(),
});

export interface PoolView {
  id: string;
  name: string;
  departmentId: string | null;
  departmentName: string | null;
  method: DistributionMethod;
  members: (PoolMember & {
    name: string;
    active: boolean;
    onLeave: boolean;
    openLeads: number;
  })[];
  onlyAvailable: boolean;
  requireSignedIn: boolean;
  enabled: boolean;
  version: number;
}

// ───────────── Settings ─────────────

export const routingSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** Stage order; stages left out are not used. */
  precedence: z
    .array(z.enum(ROUTING_STAGES))
    .min(1)
    .max(ROUTING_STAGES.length)
    .default([...ROUTING_STAGES])
    .transform((s) => [...new Set(s)]),
  /** Returning customers stay with their consultant (when still active and available). */
  keepExistingOwner: z.boolean().default(true),
  /** Team used when no rule matched; null sends them to the unassigned queue. */
  defaultPoolId: z.uuid().nullable().default(null),
  /** Outside working hours: assign as usual, or leave in the queue for the morning. */
  outsideHours: z.enum(['assign', 'queue']).default('assign'),
  /** Working hours for the "working hours" condition; null days = attendance settings. */
  workDays: z.array(z.number().int().min(0).max(6)).max(7).nullable().default(null),
  workStart: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .default(null),
  workEnd: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .default(null),
  /** A repeated enquiry within this many days is linked to the earlier one, not a new lead. */
  duplicateWindowDays: z.number().int().min(0).max(3650).default(90),
  /** Client statuses that count as converted (won) for the conversion rates. */
  wonStatusIds: z.array(z.uuid()).max(20).default([]),
});
export type RoutingSettings = z.output<typeof routingSettingsSchema>;
export const ROUTING_SETTINGS_DEFAULTS: RoutingSettings = routingSettingsSchema.parse({});
export const ROUTING_SETTINGS_KEY = 'lead_routing.settings';

// ───────────── Escalation ─────────────

export const escalationRuleInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  enabled: z.boolean().default(true),
  /** Only leads from this team (null = all). */
  poolId: z.uuid().nullable().default(null),
  /** No reply from the consultant within this many minutes. */
  responseMinutes: z.number().int().min(1).max(10_080),
  action: z.enum(['reassign', 'notify', 'reassign_and_notify']),
  /** Supervisors told on their phones. */
  supervisorIds: z.array(z.uuid()).max(20).default([]),
  /** Stop reassigning after this many times; the lead then waits in the queue. */
  maxReassignments: z.number().int().min(0).max(20).default(2),
  /** Count only time inside working hours. */
  workingHoursOnly: z.boolean().default(false),
});

export const escalationRulePatchSchema = z
  .object(patchShape(escalationRuleInputSchema.shape))
  .extend({
    version: z.number().int().positive(),
  });

export interface EscalationRuleView extends z.output<typeof escalationRuleInputSchema> {
  id: string;
  version: number;
  createdAt: string;
}

// ───────────── Meta credentials for campaign sync ─────────────

export const metaAdsSettingsSchema = z.object({
  /** act_123… ids; the CRM reads their campaigns, ad sets and ads (ads_read). */
  adAccountIds: z
    .array(
      z
        .string()
        .trim()
        .regex(/^(act_)?\d{5,25}$/, 'Use the ad account id, e.g. act_1234567890.'),
    )
    .max(20)
    .default([]),
  /** System User token with ads_read; empty keeps the saved one, null removes it. */
  accessToken: z.string().trim().max(1000).nullable().optional(),
});

// ───────────── Intake API (websites, landing pages, email parsers, integrations) ─────────────

export const leadIntakeSchema = z
  .object({
    /** Your own id for this lead: sending it twice files it once. */
    externalId: z.string().trim().min(1).max(200),
    source: z.enum(LEAD_SOURCES).default('website'),
    name: z.string().trim().max(200).nullable().default(null),
    phone: z.string().trim().max(40).nullable().default(null),
    email: z.email().max(200).nullable().default(null),
    message: z.string().trim().max(4000).nullable().default(null),
    service: z.string().trim().max(200).nullable().default(null),
    country: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2}$/)
      .nullable()
      .default(null),
    language: z.string().trim().max(10).nullable().default(null),
    utmSource: z.string().trim().max(200).nullable().default(null),
    utmMedium: z.string().trim().max(200).nullable().default(null),
    utmCampaign: z.string().trim().max(200).nullable().default(null),
    campaignId: z.string().trim().max(60).nullable().default(null),
    campaignName: z.string().trim().max(300).nullable().default(null),
    adId: z.string().trim().max(60).nullable().default(null),
    adName: z.string().trim().max(300).nullable().default(null),
    pageUrl: z.url().max(1000).nullable().default(null),
    /** Consent to be contacted, as the form asked it. */
    consent: z.boolean().default(false),
  })
  .refine((l) => l.phone || l.email, {
    message: 'Send a phone number or an email address.',
    path: ['phone'],
  });

export const intakeKeyInputSchema = z.object({ name: z.string().trim().min(1).max(80) });

export interface IntakeKeyView {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

// ───────────── Leads, logs and dashboard ─────────────

export const INTAKE_STATUSES = ['assigned', 'unassigned', 'duplicate'] as const;
export type IntakeStatus = (typeof INTAKE_STATUSES)[number];

export const intakeQuerySchema = z.object({
  status: z.enum([...INTAKE_STATUSES, 'all']).default('all'),
  source: z.enum(LEAD_SOURCES).optional(),
  assigneeId: z.uuid().optional(),
  ruleId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export const manualAssignSchema = z.object({
  userId: z.uuid().nullable(),
  reason: z.string().trim().min(3, 'Say why.').max(300),
});

export interface IntakeView {
  id: string;
  source: LeadSource;
  contactId: string | null;
  contactName: string | null;
  conversationId: string | null;
  status: IntakeStatus;
  assignee: { id: string; name: string } | null;
  department: string | null;
  pool: string | null;
  rule: { id: string; name: string } | null;
  stage: RoutingStage | 'manual' | 'queue' | null;
  method: string | null;
  category: string | null;
  priority: LeadPriority | null;
  campaignName: string | null;
  adName: string | null;
  adId: string | null;
  reason: string | null;
  repeat: boolean;
  receivedAt: string;
  firstResponseAt: string | null;
  escalations: number;
}

export interface LeadAssignmentEventView {
  id: string;
  intakeId: string | null;
  conversationId: string | null;
  from: string | null;
  to: string | null;
  by: string | null;
  method: string;
  reason: string | null;
  rule: string | null;
  at: string;
}

export const leadDashboardQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

export interface CountRow {
  key: string;
  label: string;
  count: number;
  converted: number;
}

export interface LeadDashboardView {
  days: number;
  total: number;
  autoAssigned: number;
  manuallyAssigned: number;
  unassigned: number;
  duplicates: number;
  avgResponseMinutes: number | null;
  /** Leads whose client status is a closed (won) one, ÷ total, 0–100. */
  conversionRate: number | null;
  bySource: CountRow[];
  byCampaign: CountRow[];
  byAd: CountRow[];
  byConsultant: (CountRow & { avgResponseMinutes: number | null })[];
  byDepartment: CountRow[];
  byRule: CountRow[];
  workload: { userId: string; name: string; openLeads: number; onLeave: boolean }[];
  recent: LeadAssignmentEventView[];
}

export interface LeadAutomationOptions {
  settings: RoutingSettings;
  departments: { id: string; name: string }[];
  pools: { id: string; name: string }[];
  users: { id: string; name: string }[];
  numbers: { id: string; name: string; phone: string | null }[];
  labels: { id: string; name: string }[];
  statuses: { id: string; name: string }[];
  metaAds: {
    adAccountIds: string[];
    hasToken: boolean;
    syncedAt: string | null;
    error: string | null;
  };
  can: { manage: boolean; assign: boolean };
}

export interface MetaCatalogItem {
  kind: 'campaign' | 'adset' | 'ad' | 'form';
  externalId: string;
  name: string;
  campaignId: string | null;
  adsetId: string | null;
  adAccountId: string | null;
  status: string | null;
}

/** Country from an international phone number's calling code (most common prefixes). */
const CALLING_CODES: [string, string][] = [
  ['971', 'AE'],
  ['966', 'SA'],
  ['974', 'QA'],
  ['965', 'KW'],
  ['968', 'OM'],
  ['973', 'BH'],
  ['962', 'JO'],
  ['961', 'LB'],
  ['20', 'EG'],
  ['91', 'IN'],
  ['92', 'PK'],
  ['880', 'BD'],
  ['94', 'LK'],
  ['977', 'NP'],
  ['63', 'PH'],
  ['234', 'NG'],
  ['254', 'KE'],
  ['27', 'ZA'],
  ['44', 'GB'],
  ['49', 'DE'],
  ['48', 'PL'],
  ['40', 'RO'],
  ['33', 'FR'],
  ['39', 'IT'],
  ['34', 'ES'],
  ['7', 'RU'],
  ['90', 'TR'],
  ['98', 'IR'],
  ['86', 'CN'],
  ['1', 'US'],
];

export function countryOfPhone(phoneDigits: string | null | undefined): string | null {
  if (!phoneDigits) return null;
  const d = phoneDigits.replace(/\D/g, '').replace(/^00/, '');
  const hit = [...CALLING_CODES]
    .sort((a, b) => b[0].length - a[0].length)
    .find(([code]) => d.startsWith(code));
  return hit?.[1] ?? null;
}

/** Digits of a phone with its country code (as WhatsApp ids), or null. */
export function normalizePhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, '');
  const d = trimmed.startsWith('00') ? digits.slice(2) : digits;
  const intl = trimmed.startsWith('+') || trimmed.startsWith('00');
  return intl && d.length >= 8 && d.length <= 15 ? d : null;
}
