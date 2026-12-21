# ADR 0070: Publish X posts through Buffer's API

Date: 2026-12-21 · Status: accepted

## Context

X publishing (ADR 0047) calls `POST /2/tweets` with the business's own X developer app. X no
longer offers a free tier that can post on a schedule, so a business without a paid X API plan
has no automatic X posting. Buffer offers an official GraphQL API (api.buffer.com) on its Free
plan that creates posts on a connected X account. The business wants X, and only X, to go through
Buffer; Facebook, Instagram, LinkedIn, YouTube and TikTok stay exactly as they are.

Buffer's API is verified in `docs/integrations/x-buffer.md` (read 2026-12-21). The Free plan is
small: 3 channels, 10 scheduled posts per channel, 1000 requests per channel every 30 days with a
3000 cap, 600 requests a day and 150 every 15 minutes.

## Decision

- **Buffer is a per-business provider for X only.** Each X account has `publish_via`
  (`direct` by default, or `buffer`). One account uses one way, never both, and nothing falls
  back from Buffer to the direct X API. The direct publishing sweep only takes `direct` accounts.
- **The business's own key.** Settings > Social media > X through Buffer takes the Buffer API
  key, tests it before saving, keeps it AES-256-GCM encrypted (context
  `social_buffer.api_key`) and shows only its last four characters. The key never reaches the
  browser, a response or a log line (errors are scrubbed of it). Only `social_account.manage`
  changes the integration; approvers can read the queue and act on posts.
- **Channels are fetched, then allowed.** Fetch connected accounts lists the Buffer
  organization's channels; only `twitter` channels can be allowed, each linked to an existing X
  account or added as a new one (`externalId buffer:<channelId>`). An optional list of people
  limits who may post to it; approvers and admins always may.
- **A local queue in the database.** A post for a Buffer account gets a `social_buffer_jobs`
  row next to its target. The worker sweeps every minute but calls Buffer only for jobs that are
  due within the lookahead (60 minutes by default) and only when the 15-minute, 24-hour and
  30-day windows and the 10-post cap have room, so nothing is polled minute by minute and the
  queue survives restarts. Jobs wait, with a "delayed" note, until Buffer has room.
- **Free Plan Protection, on by default.** The limits are configurable, but while protection is
  on they never exceed the Free plan's. A reserve (10%) is kept for status checks and recovery;
  optional requests (channel refresh, early status checks) stop at 85%. Usage warnings at 70, 85
  and 95% show on the dashboard and are sent once a day. A 429 blocks all calls until
  `Retry-After`. Nothing ever buys credits, upgrades the plan or turns on overages.
- **Published only when Buffer says sent.** After `createPost` the job is `scheduled` with the
  Buffer post id; it becomes `published` only when Buffer's status is `sent`, checked on a
  backing-off timetable. A create whose answer was lost is reconciled against Buffer's posts
  before it is tried again, so it is never posted twice.
- **Local checks first.** X's weighted 280-character count, 4 photos or 1 video, threads up to
  25 posts, 5 posts a day per account (Dubai day), a minimum gap, and repeated text within 72
  hours (held for review until approved).
- **Modes.** At the chosen time (`customScheduled`, Dubai time converted to UTC), add to the
  Buffer queue (`addToQueue`), next in line (`shareNext`), and Publish now (`shareNow`). Drafts,
  approval and recurring posts stay the CRM's own; Buffer's drafts are not used.
- **Statuses.** Draft, Pending approval and Approved come from the CRM post; the job has Waiting
  for Buffer, Scheduled, Publishing, Published, Failed, Paused, Cancelled, Connection expired,
  Rate limited and Requires review.

## Consequences

- Migration 0047 is additive: four new tables and three new columns with defaults. Existing posts
  and accounts are unchanged; every X account starts on `direct`.
- X video works through Buffer (Buffer's limits apply), where the direct adapter has none.
- Buffer stores what is posted and its limits apply. Posts scheduled outside the CRM count
  towards the 10-post cap and are read on each channel refresh.
- Real test posts to X are made by an admin by hand; automated tests use a fake Buffer server.
