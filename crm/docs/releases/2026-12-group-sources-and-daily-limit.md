# Release notes: group sources, posting accounts and the daily group posting limit (December 2026)

One additive upgrade. Nothing existing is removed or rewritten: groups already in the library keep
working, unlinked to any account, with one counter per platform as before. Decision: ADR 0058.
Migration: `0039_social_group_identities`.

## What is new

- **Sources tab** (Social media management → Group library → Sources): Facebook Page groups,
  Facebook profile groups and LinkedIn profile groups. Add each account that joined groups (a
  Facebook Page can be linked to the Page connected in Settings → Social media). Each card shows
  the accounts, their groups, posts in the last 24 hours, planned posts and the last import.
- **Honest import.** Facebook and LinkedIn offer no API that lists an account's groups, so each
  card says "Fetch: not offered" and imports instead from the account owner's own data export
  (Facebook "Download your information", LinkedIn "Get a copy of your data"; JSON or HTML), a CSV
  or text file, pasted addresses or one group at a time. Only addresses in the file are used;
  names without an address are listed for you to complete. A group another account already
  joined is linked, not duplicated.
- **Group list:** account column, last publication, account and category filters, sort by name,
  platform, last posted or leads, 50 per page, bulk select across pages, and "Joined by" in the
  group editor.
- **Limits:** "Enforce Daily Group Posting Limit" (on by default), a separate LinkedIn number per
  24 hours, counted per posting account, and the business's own category list for the AI. Pauses,
  group rules, frequency, gaps, batches, the campaign maximum and duplicate prevention apply even
  when the checkbox is off.
- **Create post → groups panel:** loads the ranked groups at once; search, category, country and
  account filters (Facebook profile groups, Facebook Page groups, LinkedIn groups, or one
  account); Select all eligible, Deselect all, a live counter; the posting account, score and
  reason for every group; a warning for chosen groups that need moderator approval or have
  unconfirmed permission; the AI mode is now "AI Select Relevant Groups".
- **Group tasks:** "Post as <account>" and Reschedule (a new time within the account's limits; if
  it does not fit, the next time that fits is given). Posts still count as published only when a
  person confirms.
- **Dashboards:** per-account posted in 24 hours, planned, remaining and next free time; totals
  per source; groups by category; AI-chosen campaigns. A groups summary card is on the main
  Social dashboard.

## Test results (on the branch)

- Typecheck, lint and Prettier: clean in all packages.
- Unit tests: all pass (social 54, shared 80, plus the other packages).
- API integration tests over real HTTP and Postgres: 18 group tests pass, including posting
  accounts, import linking, per-account limits, the checkbox, LinkedIn limit, reschedule and
  company isolation. The full suite passes file by file; in one sequential run a few unrelated
  tests (client statuses, RBAC invite options) can fail because other test files leave data in
  the shared test database. The client-status failures also happen on `main`.
- Migration 0039 applied to an empty copy of the schema with `prisma migrate deploy`; the schema
  diff afterwards is empty.

## Deployment

1. Merge the pull request into `main`. The release workflow builds the images, deploys to
   staging and runs its health checks.
2. Smoke-test staging: open Group library → Sources, add a Facebook profile account, import a
   CSV with two group addresses, open Create post with a group-capable post and check the groups
   load with the account shown; open Limits and save with the checkbox on.
3. Approve production. `infra/scripts/deploy.sh <tag>` takes a verified `pg_dump` and a
   pgBackRest backup **before** migrating, applies migration 0039 (a new table and two columns
   with defaults; no data rewritten), starts the new containers and checks health; on failure it
   puts the previous images back by itself.
4. After deployment: Group library → Overview loads with the per-account table; Limits shows the
   checkbox ticked; existing group tasks still list; the audit log shows
   `social_group_identity.created` after adding an account.

## Rollback

- Redeploy the previous tag: `infra/scripts/deploy.sh <previous-tag>`. Migration 0039 is
  additive, so the previous release runs on it unchanged (it ignores the new table and columns).
- Restoring the pre-deploy dump is only needed to rewind data (docs/RUNBOOK.md "Rollback").
- To remove the schema change later (only after rolling back the code):
  `DROP TABLE social_group_identities; ALTER TABLE social_destinations DROP COLUMN identity_ids;
ALTER TABLE social_manual_tasks DROP COLUMN identity_id;` and delete the row for
  `0039_social_group_identities` from `_prisma_migrations`.
