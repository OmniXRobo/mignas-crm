# 0005. Field encryption and key management

- Status: accepted
- Date: 2026-09-26

## Context

Passport numbers, ID numbers, bank details, access tokens, authenticator secrets and HR pay must be
unreadable in database dumps and backups.

## Decision

AES-256-GCM envelope per value (`packages/db/src/crypto.ts`) with a key id prefix and additional
authenticated data binding the value to its column and row. Keys come from
`FIELD_ENCRYPTION_KEYS="1:base64,2:base64"`; `FIELD_ENCRYPTION_ACTIVE_KEY` picks the key for new
writes. Old keys stay for reading until a re-encryption job has rotated every value.

## Consequences

Encrypted columns cannot be searched or sorted; where search is needed we store a keyed hash
alongside. Losing the keys means losing the data, so keys are backed up separately from the
database (docs/RUNBOOK.md).
