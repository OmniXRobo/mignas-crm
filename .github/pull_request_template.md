## What and why

<!-- One or two sentences. Link the spec section (docs/MASTER_PROMPT.md §…) and any issue. -->

## How it was verified

<!-- Commands run, test output, screenshots (light + dark, EN + AR/RTL, desktop + mobile). -->

## Definition of Done

- [ ] Acceptance criteria met (spec section linked above)
- [ ] Tests green: `pnpm test`, `pnpm test:integration`, `pnpm test:e2e` where relevant; no test skipped or weakened
- [ ] `pnpm typecheck` and `pnpm lint` clean; `pnpm format:check` passes
- [ ] Zero console errors in the browser and in API logs
- [ ] Responsive (desktop + mobile), dark mode and Arabic RTL verified; screenshots attached
- [ ] Permissions enforced and tested (RBAC/ABAC scopes; portal users never see HR/Recruitment or internal data)
- [ ] Audit-logged: every state-changing action writes an audit entry
- [ ] i18n: all user-facing strings externalized (EN + AR)
- [ ] Migration safe: backward compatible with the previous release (expand → migrate → contract), tested on a copy of real data where it matters
- [ ] Performance budget met (p95 API < 300 ms, chat open < 1 s, webhook ack < 200 ms)
- [ ] `docs/PROGRESS.md` updated; ADR added in `docs/adr/` for any decision or stack change
- [ ] No secrets committed; new env variables documented in `.env.example` (and `infra/docker-compose.yml` if servers need them)
- [ ] External APIs verified against current official docs and recorded in `docs/integrations/`

## Deployment notes

<!-- New env vars, one-off jobs, manual steps, feature flags to flip. "None" if none. -->
