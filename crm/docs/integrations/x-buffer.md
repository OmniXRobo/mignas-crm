# X through Buffer (ADR 0070)

Read on 2026-12-21 from developers.buffer.com (API reference, rate limits, uploads, errors).
Only Buffer's current GraphQL API is used, never the legacy REST API (`api.bufferapp.com/1`).

## API

- Endpoint: `POST https://api.buffer.com` with `Authorization: Bearer <API key>` and a JSON
  body `{ query, variables }`. Every query is fixed text with variables (`CrmAccount`,
  `CrmChannels`, `CrmCreatePost`, `CrmEditPost`, `CrmDeletePost`, `CrmPosts`, `CrmPostStatus`);
  nothing the user types is put into the query text.
- `account { id name email organizations { id name } }` checks the key and lists organizations.
- `channels(input: { organizationId }) { id name displayName service avatar isQueuePaused
isDisconnected isLocked }`. X channels have `service: "twitter"`.
- `createPost(input: CreatePostInput!)` with `text`, `channelId`, `schedulingType: automatic`,
  `mode` (`shareNow`, `customScheduled`, `addToQueue`, `shareNext`), `dueAt` (ISO 8601 UTC) for
  `customScheduled`, `assets` (`[{ image: { id } }]` or `[{ video: { id } }]`) and
  `metadata.twitter.thread` (`[{ text }]`, every post including the first). The answer is a union:
  `PostActionSuccess { post { id status dueAt externalLink } }`, `LimitReachedError { message }`,
  `InvalidInputError { message }` or `MutationError { message }`, all with HTTP 200.
- `editPost(input: EditPostInput!)` changes text and time; `deletePost(input: { id })` returns
  `DeletePostSuccess { id }`.
- `post(input: { id })` reads one post; several are read in one request with aliases (at most 25,
  Buffer allows 30). `posts(first, input: { organizationId, filter: { status, channelIds } })`
  lists posts, used to reconcile a create whose answer was lost and to count posts scheduled
  outside the CRM.
- Post status: `draft`, `scheduled`, `sending`, `sent`, `error`. The CRM marks a post published
  only on `sent`.
- Uploads (tus 1.0.0): `POST https://uploads.buffer.com/uploads` with `Tus-Resumable: 1.0.0`,
  `Content-Type: application/offset+octet-stream`, `Upload-Length` and `Upload-Metadata:
filename <base64>,organizationId <base64>`. `201` returns the asset id. 30 uploads a minute,
  300 an hour.

## Limits and errors

- Free plan: 3 channels, 10 scheduled posts per channel, 1000 requests per channel every 30 days
  (at most 3000), 600 requests a day, 150 every 15 minutes. Query complexity 175,000, 30 aliases.
- Headers `RateLimit` (`r` remaining, `t` seconds to reset) and `RateLimit-Policy` are read after
  each call and stored, so the dashboard shows Buffer's own count when it is fresh.
- `429` with `Retry-After` and `extensions.code: RATE_LIMIT_EXCEEDED`: all calls stop until then.
- `UNAUTHORIZED` (key refused or expired): the integration shows Key refused and posts wait.
- `FORBIDDEN` / `NOT_FOUND` on a channel: the channel is marked disconnected and its posts wait
  as Connection expired.
- `LimitReachedError`: the post waits for the window to reset. `InvalidInputError`: Requires
  review. Network errors and 5xx: retried with backoff up to 5 times; a lost answer to a create is
  reconciled first.

Not verified: Buffer's exact video limits for X (the CRM checks X's 512 MB, 140 s) and whether
`externalLink` is filled for every sent post (the CRM shows it when present).

## Long captions

A caption longer than one X post (280 weighted characters, links count 23) is sent as a thread:
cut between paragraphs, then lines, sentences and words, with paragraphs repeated word for word
(the hashtags and links a caption can carry twice) kept once. Only a caption that would need
more than 25 posts goes to a person. A thread written in the composer is used as it is. In a thread the photos or video go on the first thread item
(`metadata.twitter.thread[0].assets`) as well as the top-level `assets`: X takes each thread
post's files from its own item.

## Configuration

`.env` (both optional; the defaults are Buffer's addresses, change them only for a test server):

```
BUFFER_API_URL=https://api.buffer.com
BUFFER_UPLOADS_URL=https://uploads.buffer.com/uploads
```

The API key is not an environment variable: each business enters its own key in the CRM, where it
is encrypted with the field-encryption keyring. Rotating the keyring re-encrypts it like other
fields.

## Deployment

1. Deploy as usual (`infra/scripts/deploy.sh <tag>`); migration `0047_x_buffer_publishing` runs
   with the others. It only adds tables and columns with defaults.
2. The server must reach `api.buffer.com` and `uploads.buffer.com` on 443.
3. The worker schedules `social-buffer` every minute and `social-buffer-prune` every hour by
   itself. Nothing else is needed.
4. Every X account stays on the direct X API until an admin switches it, so nothing changes at
   deploy time.

## Rollback

- Quick: an admin presses Pause sending or Disconnect in Settings > Social media > X through
  Buffer, and switches the X accounts back to Direct X API if the business has an X app.
  Posts already in Buffer stay scheduled there; cancel them in Buffer if needed.
- Code: deploy the previous tag. The old code ignores the new tables and columns. X accounts on
  `buffer` would then publish through the direct adapter, so switch them to direct first (or
  run `UPDATE social_accounts SET publish_via = 'direct' WHERE publish_via = 'buffer';`).
- Schema (only if the tables must go):

  ```sql
  DROP TABLE IF EXISTS social_buffer_requests, social_buffer_jobs, social_buffer_channels,
    social_buffer_integrations;
  ALTER TABLE social_accounts DROP COLUMN IF EXISTS publish_via;
  ALTER TABLE social_posts DROP COLUMN IF EXISTS provider_options;
  ALTER TABLE social_schedules DROP COLUMN IF EXISTS provider_options;
  DELETE FROM _prisma_migrations WHERE migration_name = '0047_x_buffer_publishing';
  ```

## Admin guide

1. In Buffer, connect the X account and create an API key (Settings > API).
2. In the CRM, Settings > Social media > X through Buffer: paste the key, press Test connection,
   pick the organization (chosen automatically when there is one), optionally set the key's
   expiry date, and Save.
3. Press Fetch connected accounts. Allow the X channel, link it to the existing X account or add
   it as a new one, and optionally choose who may post to it.
4. Under How each X account publishes, choose Through Buffer.
5. Leave Free Plan Protection on unless the business pays for a bigger Buffer plan.
6. Social media > Scheduled links to the X queue (`/social/buffer`): usage, the queue, the next 7
   days, and posts that need attention, with Try again, Approve, Edit and Cancel.
7. The CRM reminds admins 14, 7 and 1 days before the key expires and when it has expired. Rotate
   by pasting a new key and saving; the old one is replaced.

## Manual test with a real post (admin approval needed)

Automated tests use a fake Buffer server and never reach Buffer. A real post to X is made only
by an admin who agrees to it:

1. Use a test X account connected in Buffer, or accept that the post is public.
2. Create a short text post, choose the X account, Publish now.
3. In the X queue it moves from Waiting for Buffer to Scheduled to Published, with Open on X.
4. Check the post on X, then delete it there if it was only a test.
