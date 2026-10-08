# ADR 0029: New-chat notifications on the phone app

Date: 2026-10-08 · Status: accepted

## Context

The owner asked: "need Push notifications with sounds from new chats while the app
is closed". The phone app (flydesk-mobile, Capacitor) opens soft.omnixglobalai.com in a native shell;
live updates (ADR 0020) stop when the app is closed, so Android and iOS need a push service.
Firebase Cloud Messaging is free, covers Android directly and iOS through APNs, and needs no store
listing.

## Decision

- The app asks for notification permission after sign-in and sends its FCM registration token to
  `PUT /api/v1/push/devices` (`push_devices`). The row is tied to the session that registered it:
  logout, revocation or session expiry stops notifications with no extra step. A token signed in
  by someone else moves to them. Impersonation never registers.
- The worker's `push.sweep` (every 2 s, own queue) takes inbound messages filed in the last
  10 minutes whose WhatsApp time is also recent (so imports and replays stay silent), claims each
  in `push_sent` (each message notifies once, even with several workers), and sends one
  notification per device:
  - chat held by someone → only that person;
  - chat nobody holds → everyone who can see it in the open queue, by the inbox's own
    `conversation.read` rule.
- Content like WhatsApp: title = customer name, body = text or "📷 Photo: caption",
  "🎤 Voice message"… Tag = chat id, so a newer message replaces the older notification. Tapping
  opens `/inbox?c=<chat>`. Android uses the app's "chats" channel (sound + vibration), iOS the
  default sound.
- FCM HTTP v1 is called directly with the service-account JWT grant (docs/integrations/firebase-fcm.md);
  no Google SDK. Tokens Firebase reports as unregistered are revoked.
- Without `FCM_SERVICE_ACCOUNT` the worker logs "phone notifications off" and the job does nothing.

## Consequences

- Message previews pass through Google's servers (as with any phone notification service). Staff
  who must not show previews on a lock screen can hide them in the phone's notification settings.
- Managers with company-wide chat access hear about every unassigned chat. If that is too much,
  a per-person "only my chats" setting can be added without schema changes beyond one column.
