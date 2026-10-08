# 0010. One Next.js app for two hosts, API on the same origin

- Status: accepted
- Date: 2026-09-26

## Context

Staff use soft.omnixglobalai.com and clients use user.omnixglobalai.com. Cross-site API calls would need
third-party cookies and CORS, which browsers increasingly block.

## Decision

- One Next.js app. `src/proxy.ts` rewrites every path on `PORTAL_HOST` to `/portal/*` and returns
  404 for `/portal` on the staff host.
- Caddy sends `/api/*` on both hosts to the API, so session cookies are host-only, HttpOnly,
  SameSite=Lax and first-party. In development a Next rewrite does the same.
- CSRF defence is an Origin check against the two allowed origins.

## Consequences

One build and one image for both portals. Staff and client sessions never share cookies because
each host only sees its own.
