# 0003. Transactional outbox relayed to BullMQ

- Status: accepted
- Date: 2026-09-26

## Context

Side effects (sending WhatsApp messages, emails, webhooks to automations) must happen exactly when
the database change commits, never for a rolled-back change and never lost after a commit.

## Decision

Domain code writes an `outbox_events` row in the same transaction as the change. The worker relays
unpublished rows every 2 seconds using `FOR UPDATE SKIP LOCKED`, adds each to the `domain-events`
BullMQ queue with `jobId = event id`, and marks it published. Failures keep the row with
`attempts` and `last_error` for retry.

## Consequences

At-least-once delivery with de-duplication by job id; consumers must still be idempotent.
Up to ~2 s latency between commit and job start, which suits every current use.
