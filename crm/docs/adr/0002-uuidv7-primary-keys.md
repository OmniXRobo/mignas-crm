# 0002. UUIDv7 primary keys

- Status: accepted
- Date: 2026-09-26

## Context

The spec requires UUID keys on every table. Random UUIDv4 keys scatter B-tree inserts and hurt
index locality on large, append-heavy tables (messages, audit logs).

## Decision

All primary keys are UUIDv7 (time-ordered): `@default(uuid(7))` in Prisma, and the `uuidv7`
package where the application creates ids itself (audit rows).

## Consequences

Inserts stay near the right edge of indexes. Ids leak creation time to the millisecond, which is
acceptable for an internal CRM; public URLs that must not reveal timing use separate random tokens.
