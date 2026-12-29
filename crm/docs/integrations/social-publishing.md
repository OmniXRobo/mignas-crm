# Social publishing: library, schedules and manual destinations

Checked against the official documentation on 2026-12-13 (ADR 0051). Graph API version is the
one pinned in configuration (`META_GRAPH_VERSION`).

## What the CRM publishes automatically

| Destination                    | Official API used                                                                                                                                                                                                | Media        | Notes                                                                                    |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------- |
| Facebook Page                  | Pages API `POST /{page-id}/feed` (text/link), `POST /{page-id}/photos`, Video API `POST /{page-id}/videos` (multipart `source`, `description`)                                                                   | photo, video | Page access token, `pages_manage_posts`                                                  |
| Instagram professional account | Content Publishing: `POST /{ig-user-id}/media` (image `image_url`, or `media_type=REELS` with `video_url`), poll `GET /{container}?fields=status_code` until `FINISHED`, then `POST /{ig-user-id}/media_publish` | photo, Reel  | Instagram fetches the file from the CRM's public address (`PUBLIC_API_URL`); needs media |
| LinkedIn Page                  | existing adapter (ADR 0047)                                                                                                                                                                                      | photo        | Video is by hand                                                                         |
| X                              | existing adapter (ADR 0047), or Buffer's GraphQL API per account (ADR 0070, `x-buffer.md`)                                                                                                                       | photo        | Video is by hand                                                                         |
| YouTube channel                | `videos.insert`, resumable upload: `POST /upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, then `PUT` the file to the `Location` address (ADR 0068)                                           | video, Short | Scope `youtube.force-ssl`; upload quota 100 a day per Google project by default          |

Sources: [Instagram Content Publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/),
[IG User Media](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media),
[IG Container](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-container).

## Assisted manual publishing (no official API, or approval needed)

| Kind                              | Why it is manual                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Facebook Group                    | Meta deprecated the Groups API with Graph API v19.0 (January 2024) and removed publishing to groups for all versions in April 2024. ([Meta developer community](https://developers.facebook.com/community/threads/2076398286093257/), [TechCrunch](https://techcrunch.com/2024/02/05/meta-cuts-off-third-party-access-to-facebook-groups-leaving-developers-and-customers-in-disarray/amp)) |
| LinkedIn Group                    | LinkedIn offers no API for posting to groups.                                                                                                                                                                                                                                                                                                                                               |
| LinkedIn personal profile         | Posting as a member needs LinkedIn to approve the app for member posting (`w_member_social`); until the business has it, by hand.                                                                                                                                                                                                                                                           |
| Snapchat                          | Snap's Public Profile API is only for businesses Snap has approved, and Buffer does not support Snapchat.                                                                                                                                                                                                                                                                                   |
| WhatsApp Channel, WhatsApp Status | The WhatsApp Business Platform has no API for Channels or Status.                                                                                                                                                                                                                                                                                                                           |

For these the CRM prepares the caption (caption, link, WhatsApp link, hashtags), the files to
download and a link to the destination, reminds the people who scheduled and approve posts 15
minutes before, and records who posted it, when and the post's link.

## Facebook and LinkedIn groups (ADR 0054)

Checked again on 2026-12-14: Facebook has had no API for posting to, listing or importing groups
since April 2024 (Graph API v19.0 deprecation), and LinkedIn has no public API for posting to
groups (its Compliance API is for archiving regulated members' activity, not posting). Groups are
therefore always published by a person from a prepared task; no browser automation, account
rotation or unofficial API is used.

- The group library (Social → Manage → Group library) holds each company's groups, added by
  address one at a time or pasted in bulk, deduplicated by the group id in the address.
- The CRM chooses (relevance score 0–100, minimum set by the business), paces (limits set by the
  business; none are assumed safe), prepares (caption with a tracked link and an `SG-XXXXXX`
  reference) and measures (leads matched by reference through lead routing).
- It pauses on its own after warnings, restrictions, expired tokens, permission and spam errors,
  rate limits, repeated failures and moderator rejections, and resumes only after a manager
  confirms. Meta error codes mapped: 368 (spam), 4, 17, 32, 613, 80001 and HTTP 429 (rate limit),
  10 and 200–299 (permission).

## Group sources and posting accounts (ADR 0058)

Checked again on 2026-12-15: neither Facebook nor LinkedIn has an official API that lists the
groups a Page or a person has joined. Each source card in Social → Manage → Group library →
Sources says so instead of showing a Fetch button that cannot work.

| Source                  | Fetch by API | Own data export                     | CSV / text file | Pasted addresses | One at a time |
| ----------------------- | ------------ | ----------------------------------- | --------------- | ---------------- | ------------- |
| Facebook Page groups    | No           | Facebook: Download your information | Yes             | Yes              | Yes           |
| Facebook profile groups | No           | Facebook: Download your information | Yes             | Yes              | Yes           |
| LinkedIn profile groups | No           | LinkedIn: Get a copy of your data   | Yes             | Yes              | Yes           |

- Files are read in the browser; only group addresses actually in the file are imported. Group
  names that come without an address are listed for a person to add, never guessed.
- A posting account stores no password, cookie or sign-in. It records who joined a group, so the
  24-hour limit counts per account; Facebook and LinkedIn have separate numbers set by the
  business. "Enforce Daily Group Posting Limit" (on by default) only switches the 24-hour maximum;
  pauses, group rules and the other limits always apply.

## Limits the CRM applies

- Photos: JPEG, PNG or WebP up to 15 MB (stored as JPEG); videos: MP4 up to 200 MB; 10 files.
- Publishing rules per organisation: minimum gap between posts on one account (default 60 min),
  most posts per account per local day (10), no repeat of the same content on an account within
  24 h, catch-up after downtime 60 min. These are the business's own safety rules, not platform
  limits.
- A post closer than the minimum gap (and never closer than one minute) to another on the same
  account moves to the next free time; the screen shows that time before and after saving (ADR 0074).
- The same text and files on the same account inside the repeat window need a confirmation.
- Pauses (ADR 0074): only failures of the account itself count. A pause for a rate limit starts at
  15 minutes and one for repeated failures at 30; each repeat within a day doubles it, up to 12
  hours, and then the CRM tries again by itself. An ended sign-in or a restriction waits for a
  person: connect the account again, or press Check and resume. Posts that waited go out spaced
  apart, or are skipped if the person says so.
- Instagram files are checked until Instagram has finished reading them before publishing.
- Platform rate limits (HTTP 429, Meta codes 4, 17, 32, 613, 80001) get three extra, slower tries;
  an expired token stops retries and is shown on the account in Settings.

## Simplified screens, AI pictures and AI costs (ADR 0061)

Checked 2026-12-15:

- **Joined groups.** Still no official API lists the groups a Facebook or LinkedIn account
  joined. Facebook's "Download your information" (`your_facebook_activity/groups/` or
  `this_profile's_activity_across_facebook/groups/`) lists most groups by name only; the CRM saves
  those with the platform's group search address and upgrades them when a file has the address.
- **OpenAI pictures with the logo.** `POST https://api.openai.com/v1/images/edits` (multipart,
  `image[]` reference pictures, `prompt`, `size`, `output_format=jpeg`) for GPT Image models;
  sizes are multiples of 16 within 1:3–3:1 (OpenAI Images API reference).
- **OpenAI prices used for the cost estimate** (per 1M tokens,
  [pricing](https://developers.openai.com/api/docs/pricing)): gpt-6.3-astra $8 / $40, gpt-6.2-sol
  $2 / $10, gpt-6.1-terra $1 / $5, gpt-6-luna $0.10 / $0.50; gpt-image-2.6 text input $5, image
  output $30. Other models show tokens without a cost; the provider's bill is final.
- **X Communities.** `POST /2/tweets` accepts `community_id` (X API v2 reference); not used until the business's X app
  access for it is confirmed, so communities are prepared for a person.
- **Pinterest.** API v5 `POST /v5/pins` with `boards:write` and `pins:write`; apps on Trial access
  create sandbox pins only, Standard access is needed for public pins (Pinterest API v5
  reference). Not used:
  Pins go through Buffer (ADR 0071).

## Post formats (ADR 0062)

Checked against the official documentation on 2026-12-16. The list in code is
`PLATFORM_FORMATS` in `packages/shared/src/contracts/social-formats.ts`.

| Platform                   | Automatic                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Prepared for a person                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Facebook                   | Text (`/feed`), photo (`/photos`), several photos (each `POST /{page-id}/photos` with `published=false`, then `/feed` with `attached_media[{media_fbid}]`), video (`/videos`), Reel (`POST /{page-id}/video_reels` `upload_phase=start` → `upload_url`; binary `POST` to it with `Authorization: OAuth`, `offset`, `file_size`; `upload_phase=finish`, `video_state=PUBLISHED`, `description`), Story (photo: unpublished photo then `POST /{page-id}/photo_stories {photo_id}`; video: `/video_stories` start, upload, finish) | —                                         |
| Instagram                  | Photo (`image_url`), carousel (2–10 containers with `is_carousel_item=true`, then `media_type=CAROUSEL` with `children`), Reel (`media_type=REELS`, `video_url`), Story (`media_type=STORIES` with `image_url` or `video_url`); then `media_publish` with `creation_id`                                                                                                                                                                                                                                                         | —                                         |
| LinkedIn                   | Text, photo, several photos (`POST /rest/posts` with `content.multiImage.images[{id}]`, 2–20 images from the Images API)                                                                                                                                                                                                                                                                                                                                                                                                        | Video, document (PDF/PowerPoint carousel) |
| X                          | Text, photo, up to 4 photos (`media.media_ids`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Video (chunked upload not built)          |
| YouTube                    | Video and Short (`videos.insert`, ADR 0068)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | —                                         |
| TikTok (through Buffer)    | Photo, up to 10 photos, video (ADR 0071, `x-buffer.md`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | —                                         |
| Pinterest (through Buffer) | Pin with a photo, video (ADR 0071, `x-buffer.md`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | —                                         |
| Snapchat                   | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | All formats (needs approval)              |

Limits: Facebook Reels 3–90 s, 9:16 (1080×1920), Stories up to 60 s, 30 API-published Reels per
Page per 24 hours; Instagram 100 API-published posts per 24 hours (carousels count once).
Permissions: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`;
`instagram_content_publish`.

Sources: [Facebook Reels Publishing API](https://developers.facebook.com/docs/video-api/guides/reels-publishing),
[Page Stories API](https://developers.facebook.com/docs/page-stories-api),
[Pages API: posts](https://developers.facebook.com/docs/pages-api/posts),
[Instagram Content Publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing/),
[LinkedIn MultiImage API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api),
[X Create Post](https://docs.x.com/x-api/posts/create-post).

## Not done (needs a later approval or work)

- Engagement statistics (likes, comments, reach) are not read; the dashboard says so.
- Automatic publishing to Snapchat, once Snap approves the business.

## YouTube uploads (ADR 0068)

Checked on 2026-12-20 against the YouTube Data API v3 discovery document and the
[videos.insert](https://developers.google.com/youtube/v3/docs/videos/insert) reference:
`youtube.force-ssl` (the scope the CRM already asks for) is accepted, uploads use their own quota
bucket (default 100 a day per project), titles take 100 characters and descriptions 5,000 bytes,
without `<` or `>`. The CRM asks for public; if YouTube answers private (Google has restricted
uploads from unverified projects in the past), the publication is marked published with a note.
