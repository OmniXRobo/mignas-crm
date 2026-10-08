# 0014. Grafana Alloy instead of Promtail

- Status: accepted
- Date: 2026-09-26

## Context

The spec lists Loki for logs. Promtail, Loki's classic shipper, reached end of life in favour of
Grafana Alloy.

## Decision

Grafana Alloy ships container logs to Loki. It reads Docker through a read-only socket proxy that
only allows listing containers and reading logs.

## Consequences

One maintained agent; no container gets write access to the Docker socket.
