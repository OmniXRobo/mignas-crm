# 0001. Record architecture decisions

- Status: accepted
- Date: 2026-09-26

## Context

The master prompt fixes the stack and asks that ambiguities be resolved by recording a decision and continuing.

## Decision

Use lightweight ADRs in `docs/adr/NNNN-title.md` (template `0000-template.md`). Any change to the fixed stack in `CLAUDE.md` requires an ADR.

## Consequences

Future sessions can see why a choice was made. Planned next ADRs are listed in `ARCHITECTURE.md` §6.
