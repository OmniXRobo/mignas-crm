# ADR 0051: Social media library, scheduling, recurring posts and assisted manual publishing

Date: 2026-12-13 · Status: accepted

## Context

The business asked for one place to keep social content (photos, videos, captions, hashtags,
links), publish it now, once later, or on a repeat (every n hours, daily, every 2–3 days, weekly
on chosen weekdays, monthly, several times a day, between dates, a maximum count or until
stopped), see it on a calendar, group destinations, and keep a history. They also asked for
Facebook Groups, LinkedIn groups and profiles, TikTok, Pinterest, YouTube, Snapchat and WhatsApp,
through official APIs only, with an assisted manual flow where no API is available. The existing
AI posts (ADR 0047) already publish to Pages, Instagram, X and LinkedIn Pages with approval and
retries; that pipeline must keep working unchanged.

## Decision

- **Library content** (`social_contents`, `social_media_files`) holds the reusable post: title,
  caption, hashtags, link, WhatsApp link, brand, department, category, campaign, template flag and
  status (draft, ready, archived). Files are virus-scanned, photos re-encoded to JPEG (sharp),
  MP4 videos detected by their `ftyp` box; limits 15 MB a photo, 200 MB a video, 10 files.
  Per-platform cuts of a photo are made once and cached on the file, so a reused post is never
  uploaded again. Deleting content that was ever published archives it, so history stays.
- **Schedules** (`social_schedules`) are the "when and where": kind `now`, `once`, `recurring`,
  `manual` or `draft`; accounts, manual destinations and publishing groups; a time zone (default
  Asia/Dubai). Recurrence is a wall-clock rule (`packages/shared/src/contracts/recurrence.ts`),
  computed by the same pure code on the screen, the API (calendar) and the worker.
- **Every run becomes an ordinary `social_posts` row** with `schedule_id` and `slot_at`, unique
  per (schedule, slot). The existing `sweepPublish` publishes it, so approval, retries, rate-limit
  back-off and expired-token handling are shared with AI posts. A replayed slot (restart, two
  workers) is refused by the unique key and does not count as a run.
- **Worker sweeps:** `social.schedules` every 15 s (`FOR UPDATE SKIP LOCKED`), catch-up window
  for runs missed while the server was down (default 60 min, older runs are skipped and audited
  `social_schedule.run_missed`), `social.recover` every 5 min puts posts stuck in `publishing`
  for 15 min back in the queue. Failures and by-hand reminders go out as phone notifications.
- **Publishing rules** (`app_settings` `social.publishing`): minimum minutes between posts on one
  account, most posts per account per local day, no repeat of the same content on the same
  account within n hours, catch-up minutes, and whether people without approval rights need an
  approver. A target that breaks a rule is kept as `skipped` with the reason, visible in history.
- **Assisted manual publishing.** Destinations without an official posting API are
  `social_destinations` of a named kind (Facebook Group, LinkedIn Group, LinkedIn personal
  profile, TikTok, Pinterest, Snapchat, YouTube, WhatsApp Channel, WhatsApp Status, Telegram,
  other). Runs create `social_manual_tasks`: the composed caption, the files to download, a link
  to the destination and a reminder 15 minutes before; a person marks it posted (with the post's
  link) or skipped. Nothing is ever posted through an unofficial route.
- **Video:** Facebook Pages through `POST /{page-id}/videos`, Instagram as a Reel (container with
  `media_type=REELS` and `video_url`, polled until `FINISHED`). Other platforms with video are
  manual until their APIs are approved for the business.
- **Approval:** with `requireApproval` on, a schedule made by someone without
  `social_post.approve` waits as `awaiting_approval`; editing a running schedule sends it back.
- **Calendar** shows posts, projected recurring runs and manual tasks for at most two months;
  single posts that have not gone out can be dragged to another time (`version` checked).

## Consequences

- One publishing path for AI posts and library posts; no second scheduler to keep in step.
- Engagement figures (likes, reach) are not read yet: the dashboard says so instead of showing
  numbers it does not have.
- Platforms that need app review (TikTok, Pinterest, YouTube uploads, LinkedIn personal profiles)
  are manual until the business obtains that approval; see docs/integrations/social-publishing.md.
