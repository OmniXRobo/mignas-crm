# ADR 0024: Public careers page

- Status: accepted
- Date: 2026-10-06
- Decider: the build thread (next recruitment slice after ADR 0022)

## Context

Candidates reach OmniX Global Ai through walk-ins, WhatsApp and job boards, and HR types them in by hand. A careers page lets people apply directly. ADR 0017 left it for later.

## Decision

- **Where:** `/careers` on the existing hosts, so the public address is `https://user.omnixglobalai.com/careers` (it also answers on `crm.`). No new DNS record, Caddy entry or environment variable is needed. The infra's optional `CAREERS_HOST` (careers.omnixglobalai.com) stays unused until DNS, Caddy and the API's allowed origins are set up for it.
- **What shows:** a job appears while it is open and HR ticked **Show on the careers page** (`hr_jobs.careers_visible`, migration 0014). The public API (`GET /api/v1/careers/jobs`, `GET /careers/jobs/:id`) returns the title, department name, type, location, description and posting date. It never returns the owner, the pipeline, counts or pay.
- **Applying:** `POST /api/v1/careers/jobs/:id/apply` (multipart: `data` JSON plus an optional CV) is signed out and limited to 5 a quarter-hour per address.
  - It needs a name, a mobile number in international form and ticked consent. Email, nationality, location, visa status and a message are optional.
  - The CV goes through the same checks as staff uploads (type by content, 10 MB, virus scan).
  - A hidden "website" field catches bots: when it is filled, the answer is still "received", but nothing is kept.
  - The applicant becomes a new candidate with source `website` and tag `careers-page`, on the job's first stage, owned by the job's owner.
  - Who did it is recorded as nobody (`created_by`, `actor_id` and `uploaded_by` are now nullable), and the CRM shows "sent from the careers page".
  - The audit log records `hr.careers_application_received`, including consent.
- Duplicates are not merged automatically; the candidate page's duplicate warning (ADR 0017) shows matches by phone or email.

## Consequences

- HR controls exposure per job; nothing is public by default.
- New applicants are not announced yet (there are no notifications); HR sees them in Candidates and on the job board.
