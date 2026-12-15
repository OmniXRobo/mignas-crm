# ADR 0058: Group sources, posting accounts and the daily group posting limit

Date: 2026-12-15 · Status: accepted

## Context

The business asked for a complete social media groups enhancement on top of ADR 0054: three group
sources (Facebook Page groups, Facebook personal profile groups, LinkedIn profile groups), each
with Connect account, Fetch/Sync, last sync and bulk import; a unified group list; AI categories
from the business's own list; a scheduling panel with filters and bulk selection; "AI Select
Relevant Groups"; an "Enforce Daily Group Posting Limit" checkbox with separate Facebook and
LinkedIn limits and counters per posting account; Reschedule on assisted tasks; and the group
numbers on the main Social dashboard. The request also says: show no fabricated memberships, do not
hard-code an unverified number as an official limit, never bypass restrictions with browser
automation, unofficial APIs, account switching or session cookies, and never mark a post
published that a person did not confirm.

What the platforms allow (checked 2026-12-15):

- **Facebook.** The Groups API was deprecated with Graph API v19.0 (January 2024) and removed for
  all versions in April 2024. No official API lists the groups a Page or a person joined, or
  posts in them. A person can download their own data with "Download your information" (Accounts
  Centre); its groups section is the account owner's own record.
- **LinkedIn.** No public API lists a member's groups or posts in them. A member can download
  their data with "Get a copy of your data".
- Neither platform publishes a number of group posts that is safe per day.

## Decision

1. **Posting accounts** (`social_group_identities`, migration 0039): a Facebook Page (optionally
   linked to the Page connected in Settings → Social media), a Facebook profile or a LinkedIn
   profile, with a name, an optional https address and an on/off switch. No password, cookie or
   sign-in is asked for or stored: the record only says who joined a group and posts in it, so
   limits can count per account. A group (`social_destinations.identity_ids`) can be joined by
   several accounts on its platform.
2. **"Fetch/Sync" is honest.** Each source card says fetching is not offered and why. Groups come
   in through the account owner's own export file (JSON or HTML), a CSV or text file, pasted
   addresses or one at a time. The file is read in the browser by `extractGroupLinks`
   (`packages/shared`): it keeps only group addresses that are in the file; group names found
   without an address are listed for a person to complete, never guessed. Importing for an
   account links groups already in the library to it instead of adding them twice, and records
   the account's last import time and count ("last sync").
3. **One post per group per run.** A group joined by two accounts stays one library row, so a run
   makes one task. The first switched-on linked account posts it; the task records that account
   (`social_manual_tasks.identity_id`) and the task card says "Post as …". A group whose linked
   accounts are all switched off is left out with that reason.
4. **Limits per account.** Pacing scopes are now platform plus posting account
   (`paceScope(kind, identityId)`); groups with no account share one counter per platform, as
   before. Facebook uses `maxPer24h`; LinkedIn uses `maxPer24hLinkedin`, or the Facebook number
   when empty. The business sets every number; none is presented as official.
5. **"Enforce Daily Group Posting Limit"** (`enforceDailyLimit`, on by default). Off removes only
   the 24-hour maximums. Pauses (holds), group rules and permission, each group's frequency, the
   gap between posts, batches, the campaign maximum and duplicate prevention still apply, so
   official restrictions and group rules are enforced either way.
6. **Reschedule** (`POST /social/library/tasks/:id/reschedule`): a pending or paused task moves to
   a future time within 60 days. A group task must fit its account's limits at the new time;
   otherwise the answer names the next time that fits. It is audited.
7. **Dashboard:** per account, posted in the last 24 hours, planned in the next 24 hours,
   remaining and the next free time (from the same pacing function the scheduler uses); totals per
   source; groups not linked to an account; active groups by category; campaigns where the AI
   picks groups. A summary card is on the main Social dashboard.
8. **Categories:** the business can keep its own category list (`categories` in the protection
   settings). When set, the AI files groups only under those names; admins can still correct any
   group. No category list is built into the code.

## Consequences

- Nothing is fetched from Facebook or LinkedIn and nothing is posted by the CRM in a group. If
  either platform ships an official API for this, a source can gain a real Fetch button.
- Existing groups keep working unlinked (one counter per platform). Migration 0039 only adds a
  table and two columns with defaults.
- Removing an account keeps its groups, unlinked; its tasks keep the account id for history.
