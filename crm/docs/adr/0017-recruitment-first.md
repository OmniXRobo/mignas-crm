# ADR 0017: Recruitment interviews brought forward, stored in hr_ tables

- Status: accepted
- Date: 2026-09-26
- Decider: the Founder (priority); the build thread (storage)

## Context

On 2026-09-26 the Founder said: "Main thing is Interview part and WhatsApp Workspace part." The master prompt schedules Recruitment for Phase 5. The data model planned a separate Postgres schema `hr` with row-level security.

## Decision

- **Order:** recruitment interviews are built now, alongside the Phase 1 inbox. That covers jobs, candidates, pipelines, interview scheduling and scorecards. Later slices bring requisitions, careers page, CV upload and parsing, calendar sync, self-scheduling, WhatsApp reminders and offers.
- **Storage:** tables live in the default schema with an `hr_` prefix (`hr_jobs`, `hr_candidates`, `hr_applications`, `hr_application_events`, `hr_interviews`, `hr_interview_panel`, `hr_scorecards`). They have no foreign keys to contacts or conversations, so no client-facing query can join into them. Moving them to a separate `hr` schema with RLS needs Prisma's multi-schema mode on every model. We will revisit that once the People module lands; it will be a migration, with no change to the API.
- **Access:** access is enforced in the API (`apps/api/src/recruitment/recruitment.service.ts`) and covered by `recruitment.int.test.ts`.
  - Only the HR security domain can open candidates: the HR department, Owners and the Founder, sealed in `authorize`.
  - Recruiters see their own candidates, plus candidates whose application or job they own.
  - Interview panel members outside HR (for example a Sales Manager) see only the interviews they sit on, with the candidate's name and the job. They submit their own scorecard.
  - Expected salary is encrypted, and only `compensation.read` can see or change it.
