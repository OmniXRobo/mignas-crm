# Zoom and Google Meet links (ADR 0046)

Each business connects its own Zoom or Google Workspace account in Settings → Appointment
reminders → Meeting links. Nothing is shared between businesses, and the CRM ships no Zoom or Google
credentials of its own. Secrets (Zoom client secret, Google private key) are encrypted with
`FieldCrypto`.

## Zoom: Server-to-Server OAuth app (read 2026-12-04)

Sources: [Server-to-Server OAuth](https://developers.zoom.us/docs/internal-apps/s2s-oauth/),
[Create a meeting workflow](https://developers.zoom.us/docs/isv/workflows/create-meeting/),
[Meetings API](https://developers.zoom.us/docs/api/meetings/), developer forum threads
[74272](https://devforum.zoom.us/t/unable-to-correctly-pass-start-time-in-create-meeting-api/74272),
[505](https://devforum.zoom.us/t/start-time-is-not-respected/505),
[29666](https://devforum.zoom.us/t/create-meeting-api-400-bad-request/29666),
[141357](https://devforum.zoom.us/t/meeting-scope-for-server-to-server-oauth/141357); Zoom licence
limits: Zoom knowledge base KB0068522.

- **Token:** `POST https://zoom.us/oauth/token`, form body `grant_type=account_credentials` and
  `account_id=<account id>`, header `Authorization: Basic base64(client_id:client_secret)`. Answer
  `access_token`, `token_type` (`bearer`), `expires_in` (3600), `scope`, `api_url`. No refresh
  token: ask again. FlyDesk caches the token in memory until a minute before it expires.
- **Scopes:** `meeting:write:meeting:admin` (create meetings for any user in the account) or
  `meeting:write:meeting` (the app owner's own meetings). The create-meeting page lists both.
- **Create:** `POST https://api.zoom.us/v2/users/{userId}/meetings` where `userId` is a user's
  email or id, or `me`. Body sent: `topic`, `type: 2` (scheduled), `start_time` in UTC as
  `yyyy-MM-ddTHH:mm:ssZ`, `duration` (minutes), `timezone` (IANA). Answer used: `id`, `join_url`.
- **Unverified:** the official reference section for this operation did not load; the body and
  answer fields above come from the workflow page's sample and forum answers from
  people who appear to be Zoom staff. One of them: `start_time` needs seconds, or Zoom ignores it.
  Check the first real meeting.
- **Limits:** a licensed Zoom user hosts one meeting at a time (Business and higher plans: up to
  two). Consultants meeting at the same time need their own licensed Zoom users, so FlyDesk can
  create each meeting under the consultant's own email.

## Google Meet: REST API v2 (read 2026-12-04)

Sources: [authenticate and authorize](https://developers.google.com/workspace/meet/api/guides/authenticate-authorize),
[spaces.create](https://developers.google.com/workspace/meet/api/reference/rest/v2/spaces/create),
[Space resource](https://developers.google.com/workspace/meet/api/reference/rest/v2/spaces),
[meeting spaces overview](https://developers.google.com/workspace/meet/api/guides/meeting-spaces-overview),
[service accounts](https://developers.google.com/identity/protocols/oauth2/service-account).

- **Auth:** the Meet API accepts only user authentication; domain-wide delegation counts as user
  authentication. FlyDesk uses a Google Cloud service account with domain-wide delegation for the
  scope `https://www.googleapis.com/auth/meetings.space.created`, impersonating a Workspace user.
  A Workspace super admin adds the service account's client ID in the Admin console under
  Domain-wide delegation; it can take up to 24 hours to work. Personal Gmail
  accounts cannot do this.
- **Token:** `POST https://oauth2.googleapis.com/token`, form body
  `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer` and `assertion=<JWT>`. JWT header
  `{"alg":"RS256","typ":"JWT","kid":<private_key_id>}`; claims `iss` (service account email),
  `sub` (the Workspace user), `scope`, `aud` (`https://oauth2.googleapis.com/token`), `iat`, `exp`
  (at most one hour after `iat`). Answer `access_token`, `expires_in` (3600), `token_type`.
- **Create:** `POST https://meet.googleapis.com/v2/spaces` with a Space body; FlyDesk sends
  `{ "config": { "accessType": "OPEN" | "TRUSTED" } }`. `OPEN`: anyone with the link joins
  without knocking. `TRUSTED`: the host's organisation and invited people join; others knock.
  Answer used: `meetingUri` (`https://meet.google.com/` + `meetingCode`), `name` (`spaces/…`).
- **Limits:** one active conference per space at a time. Each appointment gets its own space, so
  consultants can meet at the same time. No per-user limit is stated.
