# ADR 0036: Optional business modules, switched per business

Date: 2026-12-03 · Status: accepted

## Context

The kit is installed for more than one business. OmniX sells EAs and needs the EA store; a
consultancy (Mignas LLC) uses the same CRM for its WhatsApp inbox and has no use for the store,
licences, USDT payments, MT5 accounts or the client portal. Project rule: business-specific parts
stay out of core and sit behind configuration.

## Decision

- A module is declared once in `@flydesk/shared` (`MODULES`): its key, the permission resources it
  owns, its default and a description. The first module is `ea_store` (resources `product`,
  `license`, `payment`, `trading_account`; default on, so existing installs keep their store).
- Each module is a feature flag `module.<key>`, created by the seed with the module's default and
  never changed by a re-run. The Founder switches it on the Features page; the change is audited.
- **Off means gone, in one place each:**
  - Staff sessions drop the module's grants when the principal is built, so menus, pages, `@Can`
    checks and `/auth/me` follow without any per-screen code.
  - Controllers marked `@RequiresModule(key)` answer 404 for everyone (staff, clients, the EAs'
    licence check and the MT5 agent) before authentication.
  - The client portal (part of `ea_store`) shows "There's no client area here".
- Module state is cached for 10 seconds per organization and cleared when a flag changes.
- `GET /api/v1/modules` (public) lists the modules that are on; it reveals only module names.

## Consequences

- Turning a module off hides data but never deletes it; turning it back on restores everything.
- Roles keep their stored permissions; the role editor still shows them.
- New optional features (catalog, lead forms) can be added as modules the same way.
