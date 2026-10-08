# Firebase Cloud Messaging (phone-app notifications)

Checked 2026-10-08 against Google's discovery document
`https://fcm.googleapis.com/$discovery/rest?version=v1` (the reference pages did not render in the
build sandbox).

- Send: `POST https://fcm.googleapis.com/v1/projects/{project_id}/messages:send`, body
  `{ "message": Message }`. Scopes: `https://www.googleapis.com/auth/firebase.messaging` (or
  `cloud-platform`).
- `Message`: `token`, `notification {title, body, image}`, `data` (string → string; keys must not
  be `from`, `message_type`, or start with `google.` / `gcm.notification.`), `android`, `apns`.
- `AndroidConfig`: `priority` `NORMAL` | `HIGH` (HIGH for chat), `collapse_key`, `ttl`,
  `notification` (`channel_id`, `sound`, `tag`, `color`, `icon`, `default_vibrate_timings`,
  `notification_priority`, `click_action`…).
- `ApnsConfig`: `headers` (`apns-priority`, `apns-collapse-id`), `payload.aps` (`sound`,
  `thread-id`).
- Access token: OAuth 2.0 JWT bearer grant to the key's `token_uri`
  (`https://oauth2.googleapis.com/token`), claims `iss` = `client_email`, `scope`, `aud` =
  `token_uri`, `iat`, `exp` ≤ 1 h, signed RS256 with `private_key`.
- Dead tokens: HTTP 404 with error code `UNREGISTERED` (app uninstalled or token rotated) → the
  device row is revoked. Other errors are logged and the message is not retried.

Code: `apps/worker/src/fcm.ts`, `apps/worker/src/jobs/push.ts`. Phone side:
`flydesk-mobile/app/www/flydesk-app.js` and `MainActivity.java`.
