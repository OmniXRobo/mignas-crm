# ADR 0057: Instagram uses its Page's token, with its own check and reconnect; library uploads that work in production

Date: 2026-12-15 · Status: accepted

## Context

Two production defects on crm.mignasllc.com, reported together and fixed in one patch.

**1. Instagram showed "HTTP 401, code 190, subcode 463, access token expired" and "Receiving".**
The Facebook Page had just been reconnected with a non-expiring Page token from the business's
System User (Page check: token type PAGE, expires never, Graph API v25.0, 35 permissions, all
checks passed), yet the linked Instagram account kept the error.

What the code did:

- An Instagram account has no token of its own. `accessToken()` (`packages/social/src/oauth.ts`)
  always reads the parent Facebook Page's saved token from the database at the time of each call.
  Nothing caches a token: the publishing sweep, replies, comments and the worker read it fresh on
  every job. So after the reconnect, every new Instagram call already used the new token.
- The red text was **history**. The old short-lived Page token expired on 11 December 2026
  22:00 PST (the date in Meta's message). An Instagram call made with it on 13 December wrote
  Meta's answer into the Instagram row's `last_error`. Reconnecting the Page (`connectMeta`)
  cleared `last_error` on the Facebook row only; the Instagram upsert never touched it, and nothing
  else ever re-tested Instagram, so the error stayed for good.
- **"Receiving" ignored errors.** It was `enabled && subscribed_at`, so an account whose sign-in
  Meta refused still showed Receiving.
- **No check or reconnect for Instagram.** Settings showed these buttons for Facebook only.
- **Instagram could never be published from the library, and a paused Instagram account could
  never be resumed.** The schedule planner (`packages/social/src/library.ts`), the dashboard count
  and "resume publishing" (`social-groups.service.ts`) required the account's own
  `credentials_enc`, which an Instagram row never has. Every library schedule therefore turned
  Instagram into a by-hand task ("switched off or disconnected"), and the "token expired" pause
  opened by the failed publication (ADR 0054) refused to be resumed with "connect it first",
  holding scheduled Instagram posts indefinitely.

**2. Content library: Add file answered "Something went wrong on our side" (reference
933aca21-cba8-4b2d-a0b4-a41349fc1fc3).** That message is the API's answer to an exception that is
not an HTTP error, so the request reached the API and crashed there.

- `SocialLibraryService.uploadMedia` measured photos with `await import('sharp')`. `sharp` is a
  dependency of `@flydesk/social` and of the repository root (for `pnpm icons`), **not** of
  `@flydesk/api`. In development pnpm links the root's copy, so it resolves and every test passed.
  The production image is built with `pnpm deploy --prod`, which keeps only the API's own
  dependencies; there `import('sharp')` throws `ERR_MODULE_NOT_FOUND` on **every photo**. Reproduced
  with the Dockerfile's exact `pnpm deploy` command: `Cannot find package 'sharp'`.
- Three more limits would have failed next, all below what the screen promises (JPEG, PNG, WebP to
  15 MB; MP4 to 200 MB; 10 files): Caddy cut every `/api` request body at 25 MB; ClamAV closes a
  scan stream at 100 MB (`StreamMaxLength` default) and skips files over `MaxFileSize`; and PNG and
  WebP photos were stored as their own format under an `image/jpeg` label and `.jpg` name, which
  Instagram's publishing API (JPEG only) refuses.

## Decision

### Instagram

- `checkInstagramAccount` (`packages/social/src/instagram-check.ts`) checks the Instagram account
  with the Page's saved token, one Graph call per feature (Instagram Graph API with Facebook
  Login; all v25.0):
  `GET /{page-id}?fields=instagram_business_account{id,username,name,profile_picture_url}`
  (rediscovers which account is linked), `GET /{ig-user-id}?fields=id,username,name,profile_picture_url`
  (instagram_basic), `GET /{ig-user-id}/content_publishing_limit` (instagram_content_publish),
  `GET /{page-id}/conversations?platform=instagram` (instagram_manage_messages), and
  `GET /{ig-user-id}/media` then `GET /{ig-media-id}/comments` (instagram_manage_comments).
  The token is only in the `Authorization` header and never in a result, log or audit entry.
- **Check connection** (`POST /social/setup/accounts/:id/check`) now works for an Instagram
  account as well as a Page. **Reconnect** (`POST /social/setup/accounts/:id/reconnect`, new)
  reconnects a Page or its Instagram **with the Page token already saved**: it re-checks it,
  subscribes the app to the Page's webhooks again, and rediscovers and checks Instagram. Only when
  Meta refuses that token itself does it ask for a new Page token. Connecting a Page also runs the
  Instagram check.
- An Instagram error is cleared **only after its check passes**, and a pass lifts the account's
  open "token expired" pause (ADR 0054) with an audit entry; pauses for other reasons still need a
  person. As with a manual resume, posts whose time passed more than the catch-up window ago are
  skipped rather than sent late in a burst; nothing is deleted.
- A refused check writes Meta's reason on the account. `receiving` is now false while the latest
  error is the platform refusing the sign-in (code 190, HTTP 401, expired token), or while an
  Instagram account's Page is disconnected or switched off. The view adds `authFailed`, `parentId`
  and `verifiedAt` (migration 0038, nullable column `social_accounts.verified_at`).
- When the Page is now linked to a different Instagram account, that account is added under the
  Page and the old one is switched off with a note. It is never deleted, so its conversations
  stay.
- An Instagram account counts as connected when its Page is connected and switched on: in the
  schedule planner, the dashboard and when resuming a paused account.

### Library uploads

- `libraryPhoto` (`@flydesk/social`, where `sharp` is a real dependency) checks the content is a
  JPEG, PNG or WebP picture, turns it upright, flattens transparency onto white and stores a JPEG
  with its real width and height. The API no longer imports `sharp`.
- A guard test (`apps/api/src/dependencies.test.ts`) fails when the API imports any package that is
  not in its own `dependencies`, so this class of production-only failure cannot come back.
- `?replace=<fileId>` swaps one file in place. A wrong type, a non-MP4 video, too large a file,
  too many files, the scanner or storage being down all answer with a reason, never a bare 500.
- Caddy allows 210 MB on `/api/v1/social/library/contents/*/media` only; every other `/api` path
  keeps 25 MB. ClamAV gets `StreamMaxLength 210M` and `MaxFileSize 210M` through the image's
  `CLAMD_CONF_*` variables.
- The editor uploads several files at once, one after another with a progress bar, checks type and
  size before sending, keeps each failed file with its reason and a Retry button, and offers
  Replace on every file. A ready post without photos or videos is marked "Needs a photo or video
  for Instagram"; the planner already sends Instagram to a by-hand task with that reason rather
  than publishing it.

## Consequences

- Facebook and Instagram stay one connection with one Page token, as Meta designs it for Facebook
  Login; Instagram needs no token of its own.
- After deploying, an admin opens Settings → Social media and presses Check connection on
  Instagram once; the old error goes when the check passes.
- Uploads of 25 to 200 MB pass through the API's memory (multer); the API's 2 GB limit covers it.
