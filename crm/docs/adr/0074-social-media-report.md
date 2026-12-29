# ADR 0074: Social media report, and posting that pauses only when it must

Date: 2026-12-29 · Status: accepted · Changes ADR 0051 (pauses, spacing), ADR 0058 (holds) and ADR 0070 (long X captions)

## Context

The business posts to many accounts and had no report of what the posts did. Posting also stopped
too easily: after a few failed posts an account stayed paused until someone noticed, posts whose
time passed during the pause were lost, short-lived X and YouTube access tokens were reported as an
ended sign-in, and Instagram was asked to publish before it had finished reading the files.

## Decision

### Pauses

- A failure has a **kind**: `transient` (platform busy, network), `content` (this post is wrong) or
  `account` (the account itself: sign-in, permission, restriction). Only account failures count
  towards pausing, only since the last success or resume, not over a fixed 24 hours.
- Pauses for a rate limit or repeated failures carry `retry_at`. The CRM tries again at that time by
  itself; the wait grows with each repeat. Pauses that need a person (sign-in, restriction) stay
  until the account passes a check. Connecting the account again lifts them.
- Posts due during a pause wait and go out spaced apart. The person who resumes chooses whether to
  send or skip those that waited. A post sent twice is worse than one sent late, so an attempt whose
  outcome is not known is never repeated.

### Before scheduling

- `POST /social/schedules/preview` answers with what would happen: another post on the same account
  within the minimum gap (never less than one minute) moves the new one to the **next free time**,
  and the screen shows the time it got. Saving does the same check again under a lock.
- The same text and files on the same account inside the repeat window is a **duplicate**, compared
  by a fingerprint so that a copy of a library item is found too. The person must confirm to post it
  anyway (`allow_duplicate`, audited).
- X captions over 280 weighted characters block scheduling. Sending one as a thread is now a choice.
  Schedules approved before this change keep becoming threads.

### Report

- **A platform's figures are stored as read, or as null with a reason** (`social_post_metrics`).
  Null is never shown as 0 and never filled in. A total over platforms where some figures are
  missing is marked partial.
- Figures are the **latest lifetime totals of the posts published in the period**, since most
  platforms give no daily history per post. Reach is added up over posts, so someone who saw two
  posts counts twice; the report says so.
- Followers come from a daily snapshot per account (`social_account_metrics_daily`). The history
  starts when this ships; nothing is filled in for earlier days.
- Days are cut in the organization's own time zone (Asia/Dubai here), and the comparison period has
  the same length and ends where the period starts.
- The worker reads each account once an hour with GET requests only. Posts are read hourly for 30
  days, daily until 90. X bills each post read, so with a direct X API its posts are hourly for two
  days, then daily.
- Leads come from the CRM's own lead records by their source, never from a platform's estimate.
- Exports: CSV with formula characters neutralised, and PDF made on the server with an embedded font
  that has Arabic. Both exports are audited.

### Access

- New permission `social_report.read`. Roles that may already write or approve posts or manage
  accounts get it in the migration, because they can already see those results.
- Connected apps get the access `social:read`: two GET endpoints and nothing that writes.

## Consequences

- Facebook and Instagram need the permissions `read_insights` and `instagram_manage_insights`, so
  the business must connect Meta again once. Until then those figures show as unavailable.
- Threads has no connection in the CRM, and Snapchat is posted by hand. Their rows show counts at
  most.
- New dependencies: `pdfkit` (MIT) and `dejavu-fonts-ttf` (font, free licence) in the API image.
- Migration 0051 only adds columns and tables; the previous release runs on it.
- Rejected: estimating missing figures; reading figures live when the report opens (slow, and it
  spends the platforms' limits); a headless browser for the PDF (large image, more to patch).
