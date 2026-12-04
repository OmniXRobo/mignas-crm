# ADR 0047: Social media pages, one inbox for comments and messages, and AI posts with approval

Date: 2026-12-04 · Status: accepted

## Context

The business owner asked to connect Facebook, Instagram, TikTok, Snapchat, YouTube, LinkedIn and
X pages; bring every comment and private message into one place; assign each conversation to one
or two consultants who continue it in the CRM, with the admin deciding who sees what; and have AI
prepare post photos and captions sized for each platform, ready ahead of time, with a notification
to admins and a new Social Media Manager, then publish automatically after approval. What each
platform's API allows was checked on 2026-12-04: docs/integrations/social-media.md.

## Decision

- **A separate module, `social`** (flag `module.social`, on by default, ADR 0036), with its own
  package `packages/social` (adapters, ingest, polling, AI drafts, publishing) shared by the API and
  the worker. It does not reuse the WhatsApp `Conversation` model: comments and DMs on other
  platforms have different ids, windows and reply calls, and a thread here can have several
  assignees.
- **Data (migration 0032):** `social_oauth_apps` (each business's own developer app per platform,
  secret encrypted), `social_accounts` (a Page, profile or channel; tokens encrypted; Instagram is
  a child of its Facebook Page), `social_threads` (one per DM conversation or per top-level comment,
  `assignee_ids uuid[]`), `social_messages`, `social_posts`, `social_post_targets` (one per account,
  with its own caption, photo, size and result) and `social_plans` (weekly posting plans).
- **Platforms:** Facebook and Instagram through the business's existing Meta app (webhooks on the
  same signed endpoint); X, LinkedIn and YouTube through each business's own OAuth app, signed in
  from Settings (state encrypted, tied to the signed-in admin, 15 minutes). YouTube is comments
  only. TikTok and Snapchat show "Not available yet" with the reason, because their messaging and
  posting APIs need partner approval and TikTok requires a per-post consent screen. No platform
  logos are used: neutral icons with the platform name.
- **Inbox access:** `social_inbox.read/reply` at scope `own` for staff means only threads they are
  assigned to; `all` (team leaders, admins, owners) sees everything; `social_inbox.assign` at `all`
  assigns up to 5 people per thread (one or two in practice). Replies follow each platform's rule:
  Meta DMs are blocked 24 hours after the customer's last message; LinkedIn and YouTube have no DMs.
- **Posts:** `social_post.create` asks for a post (brief, pages, time, photo yes or no) or saves a
  weekly plan; the worker makes the draft `prepareHours` (default 48) before the slot: one caption
  per platform within its limit, and one AI photo per shape cut to each platform's recommended
  size. The post becomes "Waiting for approval", admins and Social Media Managers get a phone
  notification and a badge, and `social_post.approve` approves (with a version check), rejects,
  edits captions or asks for a new draft. Approved posts publish at their time; a failure is retried
  3 times, then shown with the platform's error. Nothing is published without an approval.
- **Social Media Manager** (`social_manager`, level 3, marketing department) is a new system role
  with every social permission; Admins get the same; staff only get their assigned threads.
- **AI keys** are the business's own (Anthropic or OpenAI for captions, OpenAI `gpt-image-2` for
  photos), entered in Settings and stored encrypted in `app_settings`. Without them, asking for a
  post answers "AI not set up" (HTTP 503) and the screen says so.
- **Instagram photos** must be at a public URL: the worker publishes them at
  `PUBLIC_API_URL/social/media/<random 32-character token>.jpg`, served only while that target is
  publishing or published. Other platforms receive the photo bytes directly.
- **Audit:** connecting, disconnecting, app keys, AI settings, assigning (with before and after),
  thread status, every reply, post requested, edited, approved, rejected, published or failed.

## Consequences

- Each business needs its own approvals: Meta App Review for the page and Instagram permissions,
  LinkedIn Community Management API, a paid X developer account (pay per use), and a Google
  OAuth client. Until then each platform card says what is missing.
- X, LinkedIn and YouTube are polled (15, 10 and 5 minutes), so their comments arrive with that
  delay; Meta arrives at once by webhook.
- Photos and files that customers send on social platforms are kept as links, not copied into
  storage like WhatsApp media; some of those links expire.
- TikTok and Snapchat need a new adapter once a business is approved; the data model already
  covers them.
