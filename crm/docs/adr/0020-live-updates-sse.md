# ADR 0020: Live updates over Server-Sent Events, with Redis between the worker and the API

- Status: accepted
- Date: 2026-10-05
- Decider: the build thread
- Changes: the master prompt's "Socket.IO (Redis adapter)" for the API's realtime channel

## Context

Chats checked for news every 5 seconds and the call bar every 2.5 seconds. New WhatsApp messages, ticks and calls are filed by the worker, a separate process from the API, so the API cannot know about them on its own. The master prompt names Socket.IO for realtime.

## Decision

- **Server-Sent Events, not Socket.IO.** Today's need is one-way: tell the open staff app that something changed. `GET /api/v1/live` is a plain HTTP event stream, so it needs no new client library, no WebSocket upgrade in the shared reverse proxy, and it uses the same session cookie as every other call. Socket.IO remains the choice if two-way features (typing indicators, "someone else is replying") need it.
- **Events carry no data.** An event only names what changed (`inbox` or `calls`). The browser then refetches what it shows through the normal API, so every permission check applies and nothing private travels on the stream. A staff member only gets topics their permissions cover.
- **Redis pub/sub** (channel `flydesk:live`) carries events from the worker (webhooks filed, media saved) and from the API (any change made through the inbox, templates or calls endpoints) to every API instance. The API gets `REDIS_URL`; without it, only the API's own changes reach browsers.
- **Bursts are merged** (250 ms) and a heartbeat every 25 seconds keeps proxies from closing the stream. The browser reconnects by itself and refreshes the session if the stream was refused.
- **Polling stays as a safety net:** every 30 seconds while live updates are connected (15 seconds for calls), and the old 5-second checks while they are not.

## Consequences

- The reverse proxy must stream `/api/*` without buffering (Caddy: `flush_interval -1`, already in infra/caddy/Caddyfile).
- Each open staff tab holds one long HTTP connection to the API.
