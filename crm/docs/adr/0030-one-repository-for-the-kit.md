# ADR 0030: One repository for the CRM, the phone app and the brand files

Date: 2026-10-08 · Status: accepted

## Context

The kit ships `crm/` (web, API, worker, infra), `mobile/` (phone app), `guides/`, `brand.json` and
`rebrand.mjs` side by side, but its GitHub workflows sat in `crm/.github`, which GitHub ignores
unless `crm/` is the repository root. OmniX wants one private repository as the only source of
truth, including the phone app and the brand files.

## Decision

- The repository root is the kit folder. Workflows moved to `.github/` at the root and run with
  `defaults.run.working-directory: crm`; Docker builds use `crm` as context.
- Git hooks (simple-git-hooks) change into `crm/` before running lint-staged and commitlint.
- Dependabot directories point into `crm/`.

## Consequences

- Paths in CI logs and artifacts are prefixed with `crm/`.
- Re-running `node rebrand.mjs` keeps working from the root, as before.
