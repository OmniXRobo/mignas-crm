import { z } from 'zod';

/** Default pipeline for a new job. Outcomes (hired, rejected…) are tracked separately. */
export const DEFAULT_STAGES = [
  'applied',
  'screening',
  'assessment',
  'interview_1',
  'interview_2',
  'offer',
] as const;
export const stageKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);

export const jobStatusSchema = z.enum(['draft', 'open', 'on_hold', 'closed']);
export const employmentTypeSchema = z.enum(['full_time', 'part_time', 'contract', 'internship']);
export const candidateSourceSchema = z.enum([
  'walk_in',
  'referral',
  'website',
  'whatsapp',
  'job_board',
  'social_media',
  'agency',
  'other',
]);
export const outcomeSchema = z.enum(['active', 'hired', 'rejected', 'withdrawn', 'talent_pool']);
export const interviewModeSchema = z.enum(['in_person', 'video', 'phone']);
export const interviewStatusSchema = z.enum(['scheduled', 'completed', 'no_show', 'cancelled']);
export const recommendationSchema = z.enum(['strong_yes', 'yes', 'no', 'strong_no']);

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? undefined : v))
    .optional();

export const jobInputSchema = z.object({
  title: z.string().trim().min(2).max(120),
  departmentKey: z.string().min(1).optional(),
  location: optionalText(120),
  employmentType: employmentTypeSchema.default('full_time'),
  status: jobStatusSchema.default('open'),
  openings: z.number().int().min(1).max(500).default(1),
  description: optionalText(5000),
  stages: z.array(stageKeySchema).min(2).max(12).optional(),
  ownerId: z.uuid().nullable().optional(),
  /** Listed on the public careers page while open (ADR 0024). */
  careersVisible: z.boolean().default(false),
});
export type JobInput = z.input<typeof jobInputSchema>;

export const candidateInputSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z
    .email()
    .max(200)
    .optional()
    .or(z.literal('').transform(() => undefined)),
  phone: z
    .string()
    .trim()
    .regex(/^\+[1-9]\d{6,14}$/, 'Use international format, e.g. +971501234567')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  nationality: optionalText(60),
  currentLocation: optionalText(120),
  uaeVisaStatus: optionalText(80),
  noticePeriod: optionalText(60),
  /** AED per month. */
  expectedSalary: z.number().int().min(0).max(10_000_000).nullable().optional(),
  source: candidateSourceSchema.default('other'),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  summary: optionalText(5000),
  /** Apply to this job straight away. */
  jobId: z.uuid().optional(),
});
export type CandidateInput = z.input<typeof candidateInputSchema>;

export const applySchema = z.object({ jobId: z.uuid() });
export const moveStageSchema = z.object({
  stage: stageKeySchema,
  note: optionalText(1000),
});
export const setOutcomeSchema = z.object({
  outcome: outcomeSchema,
  reason: optionalText(1000),
});

export const interviewInputSchema = z.object({
  applicationId: z.uuid(),
  round: z.string().trim().min(1).max(60),
  startsAt: z.iso.datetime({ offset: true }),
  durationMin: z.number().int().min(5).max(480).default(30),
  mode: interviewModeSchema.default('in_person'),
  location: optionalText(200),
  videoUrl: z
    .url()
    .max(500)
    .optional()
    .or(z.literal('').transform(() => undefined)),
  panel: z.array(z.uuid()).min(1).max(10),
  notes: optionalText(2000),
});
export type InterviewInput = z.input<typeof interviewInputSchema>;

export const interviewStatusUpdateSchema = z.object({
  status: interviewStatusSchema,
  notes: optionalText(2000),
});

export const scorecardInputSchema = z.object({
  recommendation: recommendationSchema,
  ratings: z
    .array(
      z.object({
        criterion: z.string().trim().min(1).max(60),
        score: z.number().int().min(1).max(5),
      }),
    )
    .min(1)
    .max(12),
  comments: optionalText(4000),
});
export type ScorecardInput = z.input<typeof scorecardInputSchema>;

/** Default scorecard criteria offered in the form. */
export const DEFAULT_CRITERIA = ['communication', 'experience', 'attitude', 'languages'] as const;

export interface JobSummary {
  id: string;
  title: string;
  department: { key: string; name: string } | null;
  location: string | null;
  description: string | null;
  employmentType: z.infer<typeof employmentTypeSchema>;
  status: z.infer<typeof jobStatusSchema>;
  openings: number;
  stages: string[];
  owner: { id: string; name: string } | null;
  counts: { active: number; hired: number; byStage: Record<string, number> };
  careersVisible: boolean;
  createdAt: string;
}

export interface ApplicationCard {
  id: string;
  candidate: { id: string; fullName: string; phone: string | null; source: string };
  job: { id: string; title: string };
  stage: string;
  outcome: z.infer<typeof outcomeSchema>;
  appliedAt: string;
  stageChangedAt: string;
  nextInterviewAt: string | null;
  owner: { id: string; name: string } | null;
}

export interface InterviewView {
  id: string;
  applicationId: string;
  candidate: { id: string; fullName: string };
  job: { id: string; title: string };
  round: string;
  startsAt: string;
  durationMin: number;
  mode: z.infer<typeof interviewModeSchema>;
  location: string | null;
  videoUrl: string | null;
  status: z.infer<typeof interviewStatusSchema>;
  notes: string | null;
  panel: { id: string; name: string; submitted: boolean }[];
  /** Whether the viewer is on the panel and may submit a scorecard. */
  canScore: boolean;
  /** When the last WhatsApp reminder went to the candidate (ADR 0022). */
  reminderSentAt: string | null;
}

export interface ScorecardView {
  id: string;
  interviewer: { id: string; name: string };
  recommendation: z.infer<typeof recommendationSchema>;
  ratings: { criterion: string; score: number }[];
  comments: string | null;
  submittedAt: string;
}

export interface CandidateDetail {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  nationality: string | null;
  currentLocation: string | null;
  uaeVisaStatus: string | null;
  noticePeriod: string | null;
  /** null when not given or when the viewer may not see pay. */
  expectedSalary: number | null;
  expectedSalaryHidden: boolean;
  source: string;
  tags: string[];
  summary: string | null;
  owner: { id: string; name: string } | null;
  createdAt: string;
  applications: (ApplicationCard & {
    events: {
      at: string;
      fromStage: string | null;
      toStage: string | null;
      outcome: string | null;
      note: string | null;
      /** null when the candidate applied on the careers page. */
      actor: string | null;
    }[];
    interviews: (InterviewView & { scorecards: ScorecardView[] })[];
  })[];
  duplicates: { id: string; fullName: string; matchedOn: 'phone' | 'email' }[];
  files: CandidateFileView[];
}

// ───────────── CVs and documents (ADR 0022) ─────────────

export const CANDIDATE_FILE_KINDS = ['cv', 'other'] as const;
export type CandidateFileKind = (typeof CANDIDATE_FILE_KINDS)[number];

/** PDF, Word and photos (a CV is often a phone photo); nothing that can run. */
export const CANDIDATE_FILE_TYPES: Readonly<Record<string, string>> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};
export const CANDIDATE_FILE_MAX_BYTES = 10 * 1024 * 1024;

export const candidateFileFieldsSchema = z.object({
  kind: z.enum(CANDIDATE_FILE_KINDS).default('cv'),
});

export interface CandidateFileView {
  id: string;
  kind: CandidateFileKind;
  fileName: string;
  mimeType: string;
  size: number;
  /** null when the candidate sent it from the careers page. */
  uploadedBy: string | null;
  createdAt: string;
}

export interface RecruitmentOptions {
  departments: { key: string; name: string }[];
  staff: { id: string; name: string }[];
  /** Open and edit jobs (HR Manager and above). */
  canManageJobs: boolean;
  /** See expected salaries. */
  canSeePay: boolean;
}

// ───────────── Careers page (public, ADR 0024) ─────────────

/** What the public sees of an open job: no owner, pipeline, counts or pay. */
export interface PublicJob {
  id: string;
  title: string;
  department: string | null;
  location: string | null;
  employmentType: z.infer<typeof employmentTypeSchema>;
  description: string | null;
  postedAt: string;
}

export const careersApplySchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: z
    .string()
    .trim()
    .regex(/^\+[1-9]\d{6,14}$/, 'Use international format, e.g. +971501234567'),
  email: z
    .email()
    .max(200)
    .optional()
    .or(z.literal('').transform(() => undefined)),
  nationality: optionalText(60),
  currentLocation: optionalText(120),
  uaeVisaStatus: optionalText(80),
  message: optionalText(2000),
  consent: z.literal(true, { error: 'Please agree so we can process your application.' }),
  /** Left empty by people; filled in by bots that complete every field. */
  website: z.string().max(200).optional(),
});
export type CareersApply = z.input<typeof careersApplySchema>;

/** Multipart fields of an application: `data` is the JSON of careersApplySchema. */
export const careersApplyFieldsSchema = z.object({
  data: z
    .string()
    .max(16_000)
    .transform((s, ctx) => {
      try {
        return JSON.parse(s) as unknown;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'data must be JSON' });
        return z.NEVER;
      }
    })
    .pipe(careersApplySchema),
});
