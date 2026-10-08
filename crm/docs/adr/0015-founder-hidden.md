# ADR 0015: The Founder is invisible to everyone else

- Status: accepted
- Date: 2026-09-26
- Decider: the Founder

## Context

The Founder asked, on 2026-09-26: "Founder is totally hidden from Owners, Admins, Staffs and Clients too. For any reason and place don't use Founder's things."

## Decision

Anyone holding a level-0 (Founder) role is hidden from every other role:

- **Users:** Founders are left out of every user list and picker for non-Founders. Trying to manage a Founder (reset authenticator, offboard, change roles) returns 404, as if the account did not exist.
- **Roles screen:** non-Founders do not see the Founder role.
- **Audit log:** non-Founders do not see any entry that a Founder did, did while impersonating, or that targets a Founder account. The rows stay in the hash chain, and the chain check still covers them.
- **Clients** never see staff at all.
- **Founder details:** the Founder's name and email are never used as a sender, default owner, seed value, example or log line. The seed no longer prints the Founder's email. Screen text no longer says "contact the Founder".

This is enforced in the API: `apps/api/src/users/founder-privacy.ts`. Every future feature that lists people, shows activity, assigns records or sends notifications must apply the same filter. Examples are conversations, assignments, timelines, reports and notifications.

## Consequences

- Owners see gaps in audit sequence numbers where Founder rows are hidden. This is expected.
- Tests: `rbac-matrix.int.test.ts` "the Founder is hidden from everyone else".

## Also decided the same day

- The seeded Founder account gets a one-time password (`users.password_must_change`). Until the Founder replaces it, the API blocks every route except the auth routes, and the web shows a "Choose your own password" screen.
- Every staff member can change their password in Settings. Changing it signs out their other sessions, and trusted devices stay trusted.

## Addendum 2026-10-06: "Hide Founder to all"

The Founder asked again that nobody should know a Founder exists, report to one, or see one. Checked every place a name appears on staging (dbd80ab) and closed the gaps:

- Recruitment (candidate and job owners, application history, interview panels, scorecards, CV uploads) showed the Founder's real name; it now shows "Management", as Chats already did.
- Chat notes written by the Founder said "A colleague"; they now say "Management".
- The invite email said "<inviter> invited you"; it now says "OmniX Global Ai LLC invited you".
- The Assign chats help text and the runbook no longer mention a Founder or a Founder email.

Already hidden and re-checked: user lists, pickers and assignees, the roles screen and role choices, the audit log, Chats (assignee, typing, quick replies), the client portal (shows no staff). There are no reports, approvals, escalations or notifications that route to a Founder yet; when they are built, the Founder is never a default recipient, approver or escalation target.
