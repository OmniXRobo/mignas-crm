# 0011. Rate-limit counters in memory for now

- Status: accepted
- Date: 2026-09-26

## Context

`@nestjs/throttler` keeps counters in process memory by default.

## Decision

Phase 0 runs one API instance, so in-memory counters are correct. When a second API instance is
added, switch the throttler storage to Redis in the same change.

## Consequences

Restarting the API resets counters; account lockout (5 failures, 15 minutes) is stored in the
database and is not affected.
