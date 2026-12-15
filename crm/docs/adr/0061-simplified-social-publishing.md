# ADR 0061: Simplified social media management

Date: 2026-12-15 · Status: accepted

## Context

The business asked to make Social media management simple without rebuilding it: five screens
(Connected Accounts, Content Library, Create Post, Scheduled Posts, Publishing History); no rule
screens, campaign settings or required targeting fields in the way; groups imported from the
accounts' own exports with a preview; manual and AI posts with one or several photos; "repeat
every day" with a date range and a daily time in Dubai time; a plain publishing history; AI
settings with OpenAI by default, a test button and usage costs. It also reported faults: the
group JSON import "error", photo and video upload errors, publishing failures and daily schedules
that stopped.

Causes found:

- **Group import.** Facebook's "Download your information" lists most joined groups by name only
  (on the business's real export, 94 of 109 groups had no link). ADR 0058 kept only groups with an
  address, so most of the file was "not imported", and a file without any group gave a generic
  message.
- **Uploads.** The browser accepted only JPEG, PNG, WebP and MP4. iPhone photos (HEIC) and videos
  (MOV, often HEVC) were refused before upload, and the server refused any video that was not an
  MP4 box.
- **Daily repeats.** The duplicate rules (account duplicate window, groups "already posted this
  content") counted the schedule's own earlier runs, so day two of "the same post every day" was
  refused. A run that failed to prepare left `next_run_at` in the past, so the schedule never ran
  again.
- **Check Connection** existed only for Meta accounts.

What the platforms allow did not change (ADR 0054, 0058, checked again 2026-12-15): no official
API lists or posts in Facebook or LinkedIn groups; LinkedIn member posting, TikTok, Pinterest
public pins, YouTube public uploads and Snapchat need approvals the business does not have; X
API v2 accepts a `community_id` on `POST /2/tweets` for X Communities but the business's X app
access level for it is not confirmed, so communities stay "prepared".

## Decision

1. **Five screens** (`/social/manage?tab=accounts|library|create|scheduled|history`). Old tab
   addresses open the matching new screen. The calendar, dashboard, publishing groups, group
   library sub-tabs and limits screens are no longer in the menu; their rules keep running in the
   background (approval, gaps, holds, group limits when an administrator saved them earlier). The
   old AI posts page stays reachable by its address but leaves the sidebar. Targeting fields stay
   optional in the library editor.
2. **Groups by name.** A group named without an address is saved with the platform's own group
   search address (`https://www.facebook.com/search/groups/?q=…`, LinkedIn
   `/search/results/groups/?keywords=…`) and a key `fbname:`/`liname:` + normalised name, shown as
   "Name only" with Find group. A later file with the real address upgrades it in place (same row,
   history kept); the same name again is a duplicate. Numeric group ids in a file become
   `facebook.com/groups/<id>`. The import dialog reads a whole ZIP export in the browser (only
   its group files, with the browser's own `DecompressionStream`, nothing uploaded), shows new /
   gets its address / already saved before saving, and names the problem: invalid JSON (with
   where), no group in the file, file too large, unreadable ZIP. "Fetch Groups" explains where
   the export is; "Refresh Groups" imports a newer one and never removes a group.
3. **Uploads.** Any photo or video is accepted in the browser. The server keeps H.264/AAC MP4 as
   it is and converts other videos (MOV, HEVC, WebM) to H.264 MP4 with ffmpeg (`+faststart`); an
   MP4 ffprobe cannot read is kept as before. HEIC photos are read through ffmpeg when the image
   library cannot. Every refusal says why.
4. **Photos per platform.** `social_media_files.platforms` (migration 0040): empty means every
   platform (Option A); otherwise the platforms it is for (Option B). Each platform gets its own
   photo first, else the shared one; photos are cut to the platform's recommended size, the
   original is kept, and the screen shows each cut (`GET media/:id/preview/:platform`).
5. **Daily repeats.** The duplicate checks ignore runs of the same schedule. A run that fails to
   prepare stores `social_schedules.last_error` (shown on Scheduled Posts) and is retried inside
   the catch-up window; after it the slot is recorded as missed and the schedule moves to its next
   day instead of stopping. Daily schedules created from Create Post choose groups by hand
   (`groupOptions.mode = manual`, `excludePublished = false`) and reuse the same approved post;
   nothing new is written by the AI.
6. **Create AI Post** (`POST /social/library/ai-post`): one instruction gives a draft with title,
   caption, hashtags and, when AI pictures are on, an advertising picture drawn with the saved
   logo as a reference image (OpenAI `POST /v1/images/edits` with `image[]`). The business's
   company name, website, WhatsApp numbers and contact line are saved in AI settings (`brand`)
   and given to the AI with an instruction never to invent other contact details. Regenerate text,
   picture or both; approve to schedule. The instruction is kept as the post's objective for AI
   group selection.
7. **AI settings** move into Connected Accounts: OpenAI recommended (gpt-6.1-terra for text,
   gpt-6-luna cheapest, gpt-image-2.6-sunburst for pictures), Gemini and Anthropic still
   available, any other model by name. Keys stay encrypted, are never returned or logged. Test
   text and Test picture make one tiny call. Every AI call records provider, model, tokens,
   pictures and an estimated cost (`social_ai_usage`, prices from the providers' published pages,
   null when unknown) and the screen shows this month's totals.
8. **Check Connection** for every account (`POST /social/setup/accounts/:id/verify`): Meta
   accounts run the Meta check; OAuth accounts refresh their token and read the account list.
9. **Publishing History** (`GET /social/library/results`): one row per account or group and date
   with Scheduled, Published, Failed, Manual Action Required or Pending Moderation. "Published"
   comes only from the platform's answer or, for groups, from the person who posted it; a person
   can mark a group post "waiting for moderators" (`moderation`). Failed automatic posts can be
   retried.

## Consequences

- Nothing is deleted: content, groups, schedules, connected accounts and history are kept;
  migration 0040 only adds columns and a table.
- The simplified screens hide advanced settings; they can come back as a separate screen if the
  business asks.
- Pinterest and LinkedIn personal-profile automatic posting, and X Communities, need app access
  the business must request first; until then they are prepared for a person.
