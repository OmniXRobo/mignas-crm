# ADR 0018: WhatsApp calls answered and placed in the staff member's browser

- Status: accepted
- Date: 2026-09-27
- Decider: the Founder (scope: "In chats Voice, Call, … Everything should build."); the build thread (design)

## Context

The master prompt plans WhatsApp Business Calling for Phase 7, with WebRTC and coturn. The Founder asked for calls now, with the rest of the chat features. Meta's Calling API (read 2026-09-27, docs/integrations/meta-whatsapp.md) carries the SDP offer and answer over Graph API and webhooks. Media is WebRTC (ICE, DTLS, SRTP, Opus). Meta takes the SDP in one piece; trickled ICE candidates are not described.

## Decision

- **The browser is the call end.** The staff member's browser answers the customer's SDP offer (`RTCPeerConnection`) and makes the offer for our calls. No media passes through FlyDesk's servers, so no media server is needed.
- **SDP relay:** the API relays the browser's SDP to `POST /{phone_number_id}/calls` (`pre_accept` then `accept` with the same SDP, `reject`, `terminate`, `connect`). The browser sends its SDP only after ICE gathering finishes (4 s cap).
- **Webhooks:** the worker files the `calls` field (`@flydesk/inbox` `ingestCallsValue`) into a `calls` table (migration 0010): new incoming calls, the customer's answer to our calls, RINGING, ACCEPTED and REJECTED statuses, and the end of the call. When a call ends, one chat line is added ("Voice call · 1:35", "Missed voice call"), deduplicated on Meta's call id. A missed incoming call counts as unread.
- **Who hears a call:** everyone who may reply to that chat (ADR 0016 access). The first to press Answer gets it (an atomic `ringing → connecting` update); the call takes the chat if it was unassigned. A webhook that arrives more than 60 seconds late files the call as missed, because Meta allows about 30 to 60 seconds to answer.
- **Until realtime (Socket.IO) exists,** the staff app checks for incoming calls every 2.5 seconds on every page and rings with a Web Audio tone (no sound files).
- **Switch per number:** the Founder turns calling on or off per number on Settings > WhatsApp connection. That sends `POST /{phone_number_id}/settings` with calling ENABLED, call icons shown, and call-back permission ENABLED (so a customer who calls us allows us to call back). Meta's refusal is shown as it is. The Call button appears only on numbers with calling on.
- **TURN:** optional. `WEBRTC_ICE_SERVERS` (JSON) is passed to the browser; empty by default because Meta's media servers are public. coturn stays planned for networks that block UDP.
- **Audit:** `call.answered`, `call.answer_failed`, `call.rejected`, `call.placed`, and `integration.whatsapp_calling_on/off`.

## Consequences

- Calls need a browser with a microphone permission; the app says so when it is denied or missing.
- Not built yet: moving a live call to another colleague, call hours and holidays, the call-permission request message, a missed-call auto-reply, and recording (off by default, needs legal review).
- Meta requires a messaging limit of at least 2,000 and the `calls` webhook field ticked in the Meta app. Business-initiated calls need the customer's permission and are unavailable in some countries.
- If our call's answer webhook arrives before Meta's HTTP response to `connect` (unlikely), the answer is not matched to the call and the call does not connect; the caller sees it ringing and can hang up.
