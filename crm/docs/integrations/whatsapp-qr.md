# WhatsApp by QR code (linked device)

Unofficial, interim (ADR 0073). WhatsApp publishes no API for linked devices and its terms forbid
automated or bulk use, so a number can be restricted or banned. The official route is in
`meta-whatsapp.md` and `meta-whatsapp-business-app.md`.

## Library

- `baileys` 7.2.4 (npm, MIT), read 2026-12-27 from the package itself and
  <https://github.com/WhiskeySockets/Baileys>. Pinned exactly in `apps/worker/package.json`.
- `protococktail` is pinned in `pnpm-workspace.yaml` to the version that release was built with.
  Baileys gets the CRM's pino 10 there, because pino 9's newest release has no provenance.
- Updating: read the release notes, change both pins, run
  `pnpm --filter @flydesk/worker test:integration`, then link one test number and send and receive
  a text, a photo and a voice note before release.

## How it connects

- Outbound WebSocket to `web.whatsapp.com:443` and media over HTTPS from `*.whatsapp.net`. Nothing
  comes in from outside, so there is no webhook and no port to open.
- The phone scans a code (Linked devices > Link a device). WhatsApp renews the code every 20 to 60
  seconds. A phone allows four linked devices and drops them when it has been offline for about
  14 days.
- The CRM shows as "CRM" under Linked devices and never marks the consultant as online.

## What is filed

| From WhatsApp                                  | In the CRM                                  |
| ---------------------------------------------- | ------------------------------------------- |
| Text, photo, video, voice, document, sticker   | Message; files are virus-scanned and stored |
| Location, contact card, reaction, button reply | Message or reaction                         |
| Messages typed on the phone                    | Outgoing message in the same chat           |
| Sent, delivered, read, failed                  | Ticks and the send log                      |
| Chats from before linking                      | Filed as history, see below                 |
| Groups, status, channels, calls, protocol      | Ignored                                     |

Some customers arrive with a hidden id (LID) instead of a number. Their chat works; the number is
filled in when WhatsApp reveals it.

## Older chats

With "Copy older chats when a phone is linked" on (Settings > WhatsApp, the default), the gateway asks
for the phone's history. WhatsApp sends it in parts, only in the first minutes after a scan, and the
phone decides how far back it goes. The CRM keeps one-to-one messages of the last 180 days
(`QR_HISTORY_DAYS`) and fetches files of the last 14 days; older files show as not copied, because
WhatsApp's servers usually no longer have them. Names saved on the phone are given to contacts that only show a
number. Each copy is logged (`older chats copied`) and audited
(`integration.whatsapp_qr_history_copied`).

WhatsApp does not offer it again. For a number that is already linked, or when the copy was cut short
by a restart, unlink the number, show a new code on the same card and scan again. Messages already in
the CRM are not doubled.

## States

`connecting`, `qr` (code to scan), `connected`, `reconnecting` (retries by itself), `expired` (nobody
scanned), `logged_out` (scan again), `restricted` (WhatsApp refused the number), `wrong_phone`,
`already_linked` and `unlinked`. Troubleshooting is in RUNBOOK.md.

## Not verified

Written and tested against a fake phone; the build environment cannot reach WhatsApp. Check a real
scan, older chats, send, receive, voice note and unlink with one number before the others are linked.
