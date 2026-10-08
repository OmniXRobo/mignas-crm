# 0012. TypeScript 5.9 rather than the native TypeScript 7 preview

- Status: accepted
- Date: 2026-09-26

## Context

The native (Go) TypeScript compiler is faster but its editor and decorator-metadata support was
still maturing when Phase 0 started, and NestJS relies on `emitDecoratorMetadata`.

## Decision

Pin TypeScript 5.9 across the monorepo. Revisit when NestJS and Next.js document support for 7.

## Consequences

Slower type-checks, but no tooling gaps.
