# Social media pages, comments, messages and posts (ADR 0047)

Read 2026-12-04 from each platform's official developer documentation. Every business connects
its own pages and its own developer apps in **Settings → Social media**; the CRM ships no app keys.
App secrets, page tokens, OAuth tokens and AI keys are encrypted with `FieldCrypto` and never
returned to the browser.

## What each platform allows

| Platform  | Comments in the inbox | Private messages           | Auto-publishing photo posts        | How it connects                                  |
| --------- | --------------------- | -------------------------- | ---------------------------------- | ------------------------------------------------ |
| Facebook  | Yes (webhook + poll)  | Yes; Meta decides (24h/7d) | Yes                                | Page access token (same Meta app as WA)          |
| Instagram | Yes (webhook + poll)  | Yes; Meta decides (24h/7d) | Yes, photo must be at a public URL | Comes with the Facebook Page it links to         |
| X         | Mentions (polled)     | Yes (polled)               | Yes                                | Business's own X app, OAuth 2.0 + PKCE           |
| LinkedIn  | On our own Page posts | No API for Page messages   | Yes (Page or personal profile)     | Business's own app(s), see below                 |
| YouTube   | Yes (polled)          | YouTube has no messages    | No: the API only uploads videos    | Business's own Google OAuth client               |
| TikTok    | No                    | No                         | Yes, and videos                    | The business's Buffer account, see `x-buffer.md` |
| Pinterest | No                    | No                         | Yes, and videos                    | The business's Buffer account, see `x-buffer.md` |
| Snapchat  | No                    | No                         | No, posted by hand                 | Needs Snap's approval, see below                 |

## Meta: Facebook Pages and Instagram (Graph API, `META_GRAPH_VERSION`, default v25.0)

Sources: Messenger Platform (developers.facebook.com/docs/messenger-platform), Send API and the
24-hour standard messaging window; Pages API posts (`/docs/pages-api/posts`); Webhooks for Pages
(`/docs/graph-api/webhooks/reference/page`, field `feed`); Instagram Platform with Facebook Login
(`/docs/instagram-platform/instagram-api-with-facebook-login`): messaging, comment moderation and
content publishing.

- **Connect:** the admin pastes a long-lived Page access token. The CRM reads
  `GET /{page-id}?fields=id,name,username,picture{url},instagram_business_account{id,username,name,profile_picture_url}`,
  saves the Page and, when one is linked, its Instagram professional account as a child account
  that uses the Page token. Then `POST /{page-id}/subscribed_apps` with
  `subscribed_fields=messages,message_echoes,feed` (plus `leadgen` when the Page is a lead-forms Page,
  ADR 0041, so that subscription is not lost).
- **Reading without webhooks (ADR 0059):** every 10 minutes the worker also reads the latest
  messages and comments, so the inbox fills when Meta's webhooks do not arrive (app not subscribed
  to the Page, app still in development mode, app-level webhook fields not set, or messages sent
  before the Page was connected). Messenger: `GET /{page-id}/conversations?platform=messenger&fields=participants,updated_time,messages.limit(20){id,message,created_time,from{id,name},attachments{mime_type,file_url,image_data}}&limit=25`.
  Instagram DMs: the same on the linked Page with `platform=instagram` and `from{id,username,name}`.
  Page comments: `GET /{page-id}/posts?fields=id,message,permalink_url,comments.order(reverse_chronological).limit(25){id,message,created_time,from,attachment,comments.limit(25){…}}&limit=10`.
  Instagram comments: `GET /{ig-user-id}/media?fields=id,caption,permalink,comments.limit(25){id,text,timestamp,username,from,replies{…}}&limit=10`.
  Threads use the same ids as webhooks (the person's PSID/IGSID, the top comment id) and messages
  are kept once by their Meta id, so polls and webhooks never double up. One part failing (say
  `instagram_manage_messages` missing) keeps the rest and shows the reason on the account.
- **Connecting with any token (ADR 0056, checked 2026-12-15 against Meta's "Long-Lived Access
  Tokens"):** `POST /social/setup/meta/pages` lists the Pages a pasted token can connect. A Page
  token is used as it is. For a User or System User token the CRM calls
  `GET /me/accounts?fields=id,name,access_token` and keeps only the chosen Page's own token. When
  the Meta app (WhatsApp settings) is saved, a User token is first exchanged with
  `GET /oauth/access_token?grant_type=fb_exchange_token&client_id=…&client_secret=…&fb_exchange_token=…`
  (server side only). Page tokens from a long-lived User token have no expiry date. User, System
  User and App tokens are never stored or used for Page calls.
- **Instagram through the Page (ADR 0057):** an Instagram professional account linked to the Page
  uses the Page's saved token for every call (Instagram Graph API with Facebook Login); the CRM
  stores no Instagram token. "Check connection" and "Reconnect" on the Instagram row
  (`packages/social/src/instagram-check.ts`) make these calls with that token, one at a time:
  `GET /{page-id}?fields=instagram_business_account{id,username,name,profile_picture_url}`
  (which account is linked now), `GET /{ig-user-id}?fields=id,username,name,profile_picture_url`
  (instagram_basic), `GET /{ig-user-id}/content_publishing_limit` (instagram_content_publish),
  `GET /{page-id}/conversations?platform=instagram&fields=id&limit=1` (instagram_manage_messages),
  `GET /{ig-user-id}/media?fields=id&limit=1` then `GET /{ig-media-id}/comments?fields=id&limit=1`
  (instagram_manage_comments). Reconnect also re-checks the Page token and calls
  `POST /{page-id}/subscribed_apps` again. An old error is cleared only when the checks pass.
  Instagram publishing accepts JPEG photos only, so library photos are stored as JPEG.
- **Checking the Page token (#210):** before saving, and from "Check connection" on a saved Page,
  `packages/social/src/meta-check.ts` makes these calls one at a time with the token exactly as
  pasted (trimmed; a token with a space or line break inside is refused), only in the
  `Authorization: Bearer` header. It checks the Page token found as above; it never uses a System
  User, User or App token for Page calls.
  1. `GET /me?fields=id,name`: a Page token answers with the Page. Any other id means a User or
     System User token (or another Page's) and connecting stops. The most likely cause of #210: the
     connect help asked for "a Page access token from a System User", people pasted the System
     User token itself, it could read the Page but `POST /{page-id}/subscribed_apps` answered
     403 `(#210) A page access token is required`. Get the Page token from Graph API Explorer
     ("User or Page") or `GET /me/accounts` with the System User token.
  2. `GET /debug_token?input_token=…` (Meta's own token debugger, the one call that takes the token
     as a parameter): `type` must be `PAGE`, `is_valid` true, `expires_at` 0 or in the future,
     `data_access_expires_at` in the future; missing permissions are listed. Meta may refuse this
     without an app token: then step 1 has already proved the type and each call below tests its
     own permission.
  3. `GET /{page-id}?fields=…` (the Page and its Instagram), 4. `POST /{page-id}/subscribed_apps`
     (only when connecting), 5. `GET /{page-id}/conversations?platform=messenger&fields=id&limit=1`, 6. `GET /{page-id}/posts?fields=id&limit=1`, 7. `GET /{post-id}/comments?fields=id&limit=1`.
     Steps 1–4 block connecting; 5–7 are warnings (the Page connects, that feature waits for the
     permission). Every result carries the call (without the token), HTTP status, Meta `code`,
     `error_subcode`, what it means (190 invalid/expired with its subcodes, 210 needs a Page token,
     10/200–299 permission or Page task missing, 100/803 wrong id, 4/17/32/613 rate limit, 368
     blocked) and `fbtrace_id` for Meta support. Access tokens are removed from every error message
     (`redactSecrets` in `http.ts`) and are never logged, returned or put in the audit log.
- **Permissions the Page token needs:** `pages_show_list`, `pages_manage_metadata`,
  `pages_messaging`, `pages_read_engagement`, `pages_read_user_content`, `pages_manage_engagement`,
  `pages_manage_posts`, `instagram_basic`, `instagram_manage_messages`, `instagram_manage_comments`,
  `instagram_content_publish`. Advanced access for each needs Meta App Review.
- **Webhooks:** the same signed endpoint as WhatsApp (`/api/v1/webhooks/meta`, `X-Hub-Signature-256`
  with the app secret), stored in `webhook_inbox` and filed by the worker. `object: "page"` with
  `messaging[]` is a Messenger message, `changes[].field = "feed"` with `item: "comment"` a Page
  comment; `object: "instagram"` with `messaging[]` or `field = "comments"` the Instagram ones.
  Echoes of our own sends are matched by message id and not filed twice.
- **Replies:** Messenger `POST /{page-id}/messages` with `recipient.id` and
  `messaging_type: RESPONSE`; Instagram DMs the same call on the Page. More than 24 hours after the
  customer's last message the CRM sends `messaging_type: MESSAGE_TAG, tag: HUMAN_AGENT` (ADR 0060;
  Send API "Tagged messages" and the Human Agent feature: a person may reply within 7 days of the
  customer's message; needs the Human Agent permission through App Review). The CRM never blocks
  the reply itself; when Meta refuses, the message is marked failed with Meta's reason and why.
  Facebook comment: `POST /{comment-id}/comments`; Instagram comment: `POST /{comment-id}/replies`.
- **Posts:** Facebook photo `POST /{page-id}/photos` (multipart `source` + `message`), text only
  `POST /{page-id}/feed`. Instagram: `POST /{ig-id}/media` with `image_url` + `caption` (a JPEG at a
  public URL), wait for `status_code = FINISHED`, then `POST /{ig-id}/media_publish`, then read
  `permalink`. The image URL is `PUBLIC_API_URL/social/media/<32-char random token>.jpg`, valid
  only while that target is publishing or published.
- **Limits:** Instagram allows 100 API-published posts per 24 hours per account; captions up to
  2,200 characters and 30 hashtags. Facebook allows 63,206 characters; the CRM keeps drafts to
  5,000 so they stay readable.

## X (API v2)

Sources: docs.x.com: OAuth 2.0 Authorization Code with PKCE, Create Post (`POST /2/tweets`),
Media upload (`POST /2/media/upload`), Direct Messages lookup and manage, User mention timeline,
and the pricing page (pay per use since 2026).

- **Connect:** the business creates an app in the X developer console with OAuth 2.0 on, type
  "Web App", callback `https://STAFF_HOST/api/v1/social/oauth/x/callback`, and pastes the Client ID
  and Secret in the CRM. Sign-in uses scopes `tweet.read tweet.write users.read dm.read dm.write
media.write offline.access`; access tokens last 2 hours and are refreshed with the refresh token.
- **Inbox:** every 15 minutes (to keep pay-per-use reads low) `GET /2/users/{id}/mentions` (since the last id) and
  `GET /2/dm_events` (newest first, until the last seen id). Replies: `POST /2/tweets` with
  `reply.in_reply_to_tweet_id`, `POST /2/dm_conversations/{id}/messages`.
- **Posts:** `POST /2/media/upload` (multipart `media`, `media_category=tweet_image`), then
  `POST /2/tweets` with `media.media_ids`. 280 characters for standard accounts.
- **Cost:** pay per use, billed to the business's X developer account. On 2026-12-04: creating a post
  $0.015, reading a DM or a post $0.010 each. Polling cost grows with message volume.

## LinkedIn (REST, `LinkedIn-Version` header, `LINKEDIN_API_VERSION`, default 202605)

Sources: learn.microsoft.com/linkedin: Community Management API overview and access, Posts API,
Images API, Comments API (socialActions), Organization access control, OAuth 2.0 authorization
code flow.

- **Access:** the business's LinkedIn app must be approved for the **Community Management API**
  (development tier first, then standard). Scopes: `r_organization_social`,
  `w_organization_social`, `rw_organization_admin`. Tokens last 60 days; refresh tokens where
  LinkedIn grants them, otherwise the account shows "Sign in again".
- **Connect:** after sign-in the CRM lists the Pages the person administers
  (`GET /rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED`) and saves each.
- **Posts:** `POST /rest/images?action=initializeUpload`, `PUT` the JPEG to the upload URL, then
  `POST /rest/posts` with `author: urn:li:organization:{id}`, `commentary`, `content.media.id`,
  `lifecycleState: PUBLISHED`, `visibility: PUBLIC`, `distribution.feedDistribution: MAIN_FEED`.
  The post id comes back in `x-restli-id`.
- **Inbox:** comments on our own posts from the last 30 days (`GET /rest/socialActions/{urn}/comments`),
  polled every 10 minutes; replies with `POST /rest/socialActions/{urn}/comments` and
  `parentComment`. LinkedIn has no API for Page messages, so none come in.
- **Personal profile (ADR 0069):** a second app of the business's, with **Share on LinkedIn** and
  **Sign In with LinkedIn using OpenID Connect** (the company-page app keeps Community Management
  API alone). Scopes `openid profile w_member_social`; redirect
  `/api/v1/social/oauth/linkedin_profile/callback`. The member comes from `GET /v2/userinfo`
  (`sub`); posts and images use `urn:li:person:{sub}`. Not polled: reading a member's comments
  needs `r_member_social` (partners only). Tokens last 60 days with no refresh token.

## YouTube (Data API v3)

Sources: developers.google.com/youtube/v3: CommentThreads list, Comments insert, Channels list,
quota cost table; Google OAuth 2.0 for web server apps.

- **Connect:** a Google Cloud OAuth client (Web application) with the YouTube Data API enabled,
  redirect `https://STAFF_HOST/api/v1/social/oauth/youtube/callback`, scope
  `https://www.googleapis.com/auth/youtube.force-ssl`, `access_type=offline`, `prompt=consent`.
- **Inbox:** `GET /commentThreads?allThreadsRelatedToChannelId=…&order=time` every 5 minutes (1
  quota unit), replies `POST /comments` with `snippet.parentId` (50 units). Default quota 10,000
  units a day.
- **No messages, no photo posts:** YouTube has no private messages, and the API uploads videos
  only (community posts have no API). The posts screen does not offer YouTube.

## TikTok, Pinterest and Snapchat

- **TikTok:** published through Buffer (ADR 0071). TikTok's own Content Posting API needs an
  audit; unaudited apps can only post privately, and each post must show TikTok's consent screen.
  Its Business Messaging API is invite/approval only, so messages and comments stay in TikTok.
- **Pinterest:** published through Buffer (ADR 0071). Pinterest's own API needs Standard access
  for public Pins.
- **Snapchat:** no automatic posting. Snap's
  [Public Profile API](https://developers.snap.com/api/marketing-api/Public-Profile-API/GetStarted)
  is allowlist-only and Buffer does not support Snapchat (read 2026-12-22). Add the profile as a
  place posted by hand: the CRM prepares the caption and file and reminds the people who post.
- **Asking Snap for access:** have a Snap business account and a Public Profile, create an OAuth
  app in Ads Manager > Business Details, then send its client ID and the intended use to a Snap
  contact. When Snap approves, an adapter can be added in `packages/social/src/adapters/`.

## AI drafts

Sources: docs.anthropic.com Messages API; platform.openai.com Responses API and Images API
(`gpt-image-2`; `gpt-image-1` was retired).

- Captions: Anthropic `POST /v1/messages` (default `claude-sonnet-5-5`) or OpenAI `POST /v1/responses`,
  asked for JSON with one caption per platform, within each platform's limit, and one image prompt.
- Photos: OpenAI `POST /v1/images/generations` with `gpt-image-2`, `output_format: jpeg`, any size in
  multiples of 16. One image is drawn per shape and cut to each platform's size with `sharp`
  (cover crop): Facebook and Instagram 1080×1350, LinkedIn 1200×1200, X 1600×900. Caption limits used: Instagram 2,200, LinkedIn 3,000, X 280.
- Keys are the business's own, entered in Settings → Social media → AI, stored encrypted.
- Gemini (ADR 0050). Sources, checked 2026-12-12: ai.google.dev/api/generate-content (method not
  deprecated), the Gemini Developer API pricing page (aistudio.google.com/docs/pricing) and
  ai.google.dev/gemini-api/docs/rate-limits.
  - `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`, key in
    the `x-goog-api-key` header (never in the URL), `systemInstruction`, `contents`, and
    `generationConfig.responseMimeType: application/json`. Text is read from
    `candidates[0].content.parts[].text`, skipping parts marked `thought`.
  - Free-tier text models offered (pricing page "Free of charge" for text in and out):
    `gemini-3.8-flash` (default), `gemini-3.6-flash`, `gemini-3.5-flash-lite`,
    `gemini-3.1-flash-lite`, `gemini-3-flash-preview`, `gemini-2.5-flash-lite`. Live, speech and
    image models are left out. The list is `GEMINI_FREE_TIER_MODELS` in `packages/shared`.
  - The free tier needs no billing; once billing is set up on the Google project the same key is
    billed, so the settings screen asks for a key from a project without billing.
  - Limits are per project: requests per minute, tokens per minute and requests per day; the daily
    quota resets at midnight Pacific time. Over a limit Google answers `429 RESOURCE_EXHAUSTED` with
    a `QuotaFailure` whose `quotaId` names the limit (`…PerDay…` or `…PerMinute…`).
- Own photos: JPEG, PNG or WebP up to 15 MB, virus-scanned, checked by content with `sharp`,
  turned upright and cut to each platform's size like AI photos.
- Drafts are made `prepareHours` (default 48) before the slot, so admins and social media managers
  are told well before the post time.

## Unverified until first live use

- The report's figures (social-metrics.md) are tested against recorded answers only. Compare the
  first hourly read with each platform's own screen.
- Instagram comment webhook payload field names for replies to replies (we file by `id` and
  `parent_id` as documented).
- LinkedIn's refresh-token grant for Community Management apps (depends on LinkedIn's approval
  tier); without it the account asks to sign in again after 60 days.
- X DM event `dm_conversation_id` on events read by the DM lookup (documented, not yet seen live).
