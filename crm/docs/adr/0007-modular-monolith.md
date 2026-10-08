# 0007. Modular monolith

- Status: accepted
- Date: 2026-09-26

## Context

One small team, one VPS, many business domains that share contacts and money.

## Decision

One NestJS API with bounded modules (controller → service → domain → repository), one worker, one
Next.js app. Modules talk through services and outbox events, not each other's tables.

## Consequences

One deploy and one database to operate. A module can be split out later along its event boundary
if load demands it.
