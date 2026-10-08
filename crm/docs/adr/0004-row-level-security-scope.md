# 0004. Where row-level security applies

- Status: accepted
- Date: 2026-09-26

## Context

The RBAC/ABAC engine (packages/shared) decides access in the API and turns scopes into `where`
filters. A missed filter in one query would leak data. Postgres RLS can backstop that but adds
per-connection context and complicates pooling.

## Decision

Phase 0 enforces scope in the API (engine + `scopeFilter`) and ships the `app.*` helper functions
for RLS. RLS policies are switched on for the most sensitive tables as they arrive: HR (Phase 5),
finance (Phase 2) and documents (Phase 3), with the user context set per transaction.

## Consequences

Every list endpoint must use `scopeFilter`; the permission-matrix tests guard this. Sensitive
modules get defence in depth once their tables exist.
