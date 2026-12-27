# Integrations

One file per external system, written **before** implementation from the current official documentation. Each file records: doc URLs and date read, API version pinned, endpoints used, auth, webhooks and signature scheme, rate limits, size/type limits, error codes, and anything we could not verify.

Planned: `meta-whatsapp.md`, `meta-instagram.md`, `meta-messenger.md`, `meta-lead-ads.md`, `meta-marketing-api.md`, `meta-capi.md`, `respondio.md`, `payment-<gateway>.md`, `email-<provider>.md`, `google-calendar.md`, `microsoft-graph.md`, `anthropic.md`, `google-ads.md`.

Verified so far: `whatsapp-qr.md` (2026-12-27, ADR 0073, Baileys linked device, unofficial; real phone still to be checked). `x-buffer.md` (2026-12-22, ADR 0070 and 0071, Buffer GraphQL API for X, TikTok and Pinterest). `social-media.md` (2026-12-04, ADR 0047, Facebook, Instagram, X, LinkedIn, YouTube; Snapchat needs Snap's approval). `meta-whatsapp.md` (2026-09-26), `meta-whatsapp-business-app.md` (2026-11-28, coexistence, ADR 0034), `meta-lead-ads.md` (2026-12-03, ADR 0041, signature on Page webhooks still to confirm). `meeting-links.md` (2026-12-04, ADR 0046, Zoom and Google Meet; Zoom's create-meeting fields to confirm on the first real meeting). Partly verified: `respondio.md` (2026-10-07, import only).

EA store (ADR 0031, 2026-10-08): `crypto-payments.md` (TronGrid and EVM JSON-RPC, verified),
`licence-check.md`, `mt5-agent.md` and `mt5-live-feed.md` (our own contracts).
