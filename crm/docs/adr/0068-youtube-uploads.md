# ADR 0068: Upload YouTube videos and Shorts automatically

Date: 2026-12-20 · Status: accepted

## Context

YouTube is connected through each business's own Google Cloud OAuth client (ADR 0047), with the
`youtube.force-ssl` scope for comments. Until now YouTube videos and Shorts were prepared as
manual tasks (ADR 0051, ADR 0062), because uploads from unverified API projects were documented as
locked to private. Businesses want scheduled YouTube posts to go out from the CRM like Facebook and
Instagram.

Checked on 2026-12-20 against Google's YouTube Data API v3 discovery document and the
`videos.insert` reference:

- `videos.insert` accepts any of `youtube`, `youtube.force-ssl`, `youtube.upload` and
  `youtubepartner`, so the existing sign-in already allows uploads; no new scope, and no second
  sign-in, is needed.
- Upload paths: `POST https://www.googleapis.com/upload/youtube/v3/videos` with
  `uploadType=resumable` (or multipart); accepted types `video/*` and `application/octet-stream`;
  up to 256 GiB.
- Quota: uploads use a dedicated upload bucket (1 unit a call, by default 100 uploads per project
  per day and 100 per minute).
- `snippet.title` up to 100 characters, `snippet.description` up to 5,000 bytes, neither may
  contain `<` or `>`. `status.privacyStatus` is public, unlisted or private (default public).
- Google's wording on unverified projects has changed over time: older pages lock their uploads to
  private, the current discovery document says they are not restricted. The CRM therefore asks
  for public and reports what YouTube actually answered.

## Decision

- The YouTube adapter gains `publish` with `publishesVideo`: a resumable upload (metadata POST
  with `X-Upload-Content-Type` and `X-Upload-Content-Length`, then one PUT of the file to the
  `Location` address). Title: the content's title, else the caption's first line, cleaned and cut
  to 100 characters. Description: the caption, cleaned and cut to 5,000 bytes. `privacyStatus`
  public, `selfDeclaredMadeForKids` false. Shorts link to `youtube.com/shorts/{id}`, videos to
  `watch?v={id}`.
- When YouTube answers with any privacy other than public, the publication is still recorded as
  published, with a note (shown in grey in Publishing History, not as an error) saying YouTube kept
  it private and why.
- `SocialPlatformInfo.publishVideo` marks a platform that publishes library videos though it has
  no text or photo posts. YouTube keeps `publish: false`, so AI picture posts and plans never target
  it; library posts and schedules do, for the formats `video` and `short` (now `auto` in
  `PLATFORM_FORMATS`). "Select all" on a schedule leaves YouTube unticked, since photo content
  cannot go there.
- Errors follow the existing publishing rules: up to three tries, and a 401 means the sign-in
  must be renewed in Settings. YouTube's own reason (say `quotaExceeded`) is shown on the failed
  publication.

## Consequences

- Posts already turned into manual tasks stay manual; new runs upload.
- Nothing business-specific: no category, tags or channel are hard-coded. Each business's own
  Google project and its daily upload limit apply.
