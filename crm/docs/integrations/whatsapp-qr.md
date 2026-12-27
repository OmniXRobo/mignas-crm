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

| From WhatsApp                                      | In the CRM                                  |
| -------------------------------------------------- | ------------------------------------------- |
| Text, photo, video, voice, document, sticker       | Message; files are virus-scanned and stored |
| Location, contact card, reaction, button reply     | Message or reaction                         |
| Messages typed on the phone                        | Outgoing message in the same chat           |
| Sent, delivered, read, failed                      | Ticks and the send log                      |
| Groups, status, channels, calls, history, protocol | Ignored                                     |

Some customers arrive with a hidden id (LID) instead of a number. Their chat works; the number is
filled in when WhatsApp reveals it.

## States

`connecting`, `qr` (code to scan), `connected`, `reconnecting` (retries by itself), `expired` (nobody
scanned), `logged_out` (scan again), `restricted` (WhatsApp refused the number), `wrong_phone`,
`already_linked` and `unlinked`. Troubleshooting is in RUNBOOK.md.

## Not verified

Written and tested against a fake phone; the build environment cannot reach WhatsApp. Check a real
scan, send, receive, voice note and unlink with one number before the others are linked.
