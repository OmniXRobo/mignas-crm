# 0006. Pin the Meta Graph API version

- Status: accepted
- Date: 2026-09-26

## Context

Meta ships a Graph API version roughly every quarter and retires each after about two years.
Unpinned calls silently change behaviour.

## Decision

One setting, `META_GRAPH_API_VERSION`, used by every Meta adapter. Before Phase 1 code is written
the current stable version is checked against Meta's changelog and recorded in
docs/integrations/meta.md. Upgrades are a deliberate change with a contract-test run.

## Consequences

We watch Meta's deprecation notices and upgrade at least yearly.
