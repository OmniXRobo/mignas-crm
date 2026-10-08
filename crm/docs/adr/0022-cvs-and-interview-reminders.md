# ADR 0022: Candidate CVs and WhatsApp interview reminders

- Status: accepted
- Date: 2026-10-06
- Decider: the build thread

## Context

ADR 0017 left CV upload and WhatsApp reminders for later recruitment slices. The Founder named Interviews and WhatsApp as the two priorities.

## Decision

- **CVs and documents** (`hr_candidate_files`, migration 0013). HR, the Founder, Owners and a recruiter for their own candidates upload PDF, Word, JPG or PNG files up to 10 MB on the candidate's page. The first bytes must match the type, so a renamed program is refused, and the virus scanner checks every file (fail closed when it is configured but not answering). Files are stored privately under `org/<org>/hr/candidates/<candidate>/`. Downloads always save to disk and are audited. Removing a file hides it and keeps the stored copy for the audit trail. Interview panel members outside HR do not see files, as ADR 0017 limits them to the interview itself.
- **WhatsApp reminders.** On a scheduled interview, HR picks a connected number and an approved template; variables named for the interview (date, time, job, location, link, round, first name) are filled in and can be edited before sending. `POST /api/v1/recruitment/interviews/:id/whatsapp-reminder` opens (or finds) the chat with the candidate's mobile exactly as "New chat" does (ADR 0021) and sends the template through the normal chat path (ADR 0019), so the candidate's answer arrives in Chats. A reminder that WhatsApp accepts sets `hr_interviews.reminder_sent_at` and adds a line to the application history; every attempt is audited.
- **Sending is by hand for now.** An automatic reminder the day before needs a chosen default template per organization and a scheduled job; that comes once the Founder has an approved reminder template in WhatsApp Manager.

## Consequences

- The person sending needs both recruitment access and chat access; the chat with the candidate is theirs.
- The candidate becomes a WhatsApp contact like any customer; HR data (pay, scorecards, files) stays in the `hr_` tables and never joins to contacts.
