# 0009. In-house TOTP instead of a library

- Status: accepted
- Date: 2026-09-26

## Context

TOTP (RFC 6238) is about 40 lines on top of Node's HMAC. The popular libraries were either
unmaintained or pulled in large dependency trees at the time of writing.

## Decision

`apps/api/src/auth/totp.ts` implements RFC 4226/6238 (SHA-1, 30 s, 6 digits, ±1 step) with
constant-time comparison and replay protection (`last_used_step`). Unit tests use the RFC test
vectors. Secrets are field-encrypted (ADR 0005).

## Consequences

We own the code; it is small and covered by the RFC vectors and the end-to-end sign-in tests.
