# Runbook

Status: Phase 0 procedures written 2026-09-26; each is rehearsed on staging before production.
Server layout, pipeline and backups: `DEPLOYMENT.md`. All commands run on the server as `deploy`.
`fd` is `infra/scripts/fd` (Docker Compose for the running release, see `DEPLOYMENT.md` §4).

| Procedure                                                    | Phase | Section                                                       |
| ------------------------------------------------------------ | ----- | ------------------------------------------------------------- |
| Deploy                                                       | 0     | [Deploy](#deploy)                                             |
| Rollback                                                     | 0     | [Rollback](#rollback)                                         |
| Restore from backup, weekly restore test                     | 0     | [Restore](#restore)                                           |
| Rotate field-encryption keys                                 | 0     | [Rotate field-encryption keys](#rotate-field-encryption-keys) |
| Rotate other secrets                                         | 0     | [Rotate other secrets](#rotate-other-secrets)                 |
| First Founder account                                        | 0     | [First Founder account](#first-founder-account)               |
| Onboard / offboard staff, lost authenticator                 | 0     | [Staff](#onboard-and-offboard-staff)                          |
| Running the end-to-end tests                                 | 0     | [E2E](#running-the-end-to-end-tests)                          |
| Meta webhook troubleshooting (incl. `subscribed_apps` check) | 1     | to be written                                                 |
| Rotate Meta System User token                                | 1     | to be written                                                 |
| Add a WhatsApp number                                        | 1     | to be written                                                 |
| Incident response and breach notification                    | 0 / 8 | to be written                                                 |
| Respond.io cutover (M6)                                      | 8     | to be written                                                 |

## Deploy

Normal path: tag and push; GitHub Actions does the rest.

```bash
git tag v0.2.0 && git push origin v0.2.0
```

1. Watch **Actions → Release**: images build, Trivy passes, staging deploys.
2. Check staging: sign in, open the pages touched by the release, `fd ps` shows everything healthy.
3. Approve the `production` environment in the run. Production deploys the same images.
4. After production: `https://crm.mignasllc.com/api/v1/health/ready` returns
   `{"status":"ok","database":"ok"}`; Uptime Kuma is green; GlitchTip shows no new errors.

Manual deploy of a tag whose `infra/` is already on the server (e.g. re-running after a fix to
`.env`):

```bash
/srv/flydesk/releases/v0.2.0/infra/scripts/deploy.sh v0.2.0
tail -f /srv/flydesk/logs/deploy.log
```

Useful switches: `HEALTH_TIMEOUT=300` (slow first start), `SKIP_PULL=1` (images loaded by hand).

If the deploy stops **before** "starting application containers" (backup, migration or seed
failed), the previous release is still serving. Read the error, fix, redeploy. If the migration
failed half-way, see [Restore → pre-deploy dump](#from-the-pre-deploy-dump).

## Rollback

`deploy.sh` rolls back automatically when the new release is not healthy within
`HEALTH_TIMEOUT`. To roll back by hand (e.g. a bug found after a healthy deploy):

```bash
cat /srv/flydesk/state/current_tag             # what runs now
ls -1t /srv/flydesk/releases                   # releases still on the server (last 5)
/srv/flydesk/releases/v0.1.0/infra/scripts/deploy.sh v0.1.0
```

This redeploys the older images (with a fresh pre-deploy backup) but **does not revert the
database schema**. That is safe because every migration must be backward compatible with the
previous release. If a release shipped a destructive migration by mistake, restore the pre-deploy
dump instead (below) and accept the data written since.

## Restore

Always restore into a scratch container first, check, and only then replace production data.
Stop writers before replacing production data: `fd stop web api worker whatsapp-qr`.

### Point in time (pgBackRest)

1. Pick the target time (UTC), e.g. just before a bad batch job: `2026-10-03 09:41:00+00`.
2. Rehearse: `infra/scripts/restore-test.sh` restores the latest state; for a point in time, run
   the same container steps by hand with `--type=time "--target=2026-10-03 09:41:00+00"
--target-action=promote` and inspect the data.
3. Replace production:

   ```bash
   fd stop web api worker whatsapp-qr pgbouncer
   fd stop postgres
   fd run --rm --no-deps --user postgres postgres \
     pgbackrest --stanza=flydesk --repo=1 --delta --type=time \
     "--target=2026-10-03 09:41:00+00" --target-action=promote restore
   fd up -d postgres
   fd logs -f postgres        # wait for "database system is ready to accept connections"
   fd exec -u postgres postgres pgbackrest --stanza=flydesk check
   fd up -d
   ```

   Numbers linked by QR code (ADR 0073) go back to old connection keys. If messages on one stay
   unreadable, unlink it and scan again.

4. Take a new full backup (`--repo=1 --type=full backup`); the restore starts a new timeline.
5. Record the incident: what was lost (writes after the target time), who was told.

### From the pre-deploy dump

```bash
ls -1t /srv/flydesk/backups/                                  # newest first
infra/scripts/restore-test.sh --dump /srv/flydesk/backups/<file>.dump   # check it first
fd stop web api worker whatsapp-qr pgbouncer
fd exec -T postgres pg_restore -U flydesk -d flydesk --clean --if-exists --no-owner --exit-on-error \
  < /srv/flydesk/backups/<file>.dump
fd up -d
```

Everything written after the dump was taken is lost; prefer point-in-time when pgBackRest is on.

### A deleted or overwritten file (MinIO)

Buckets are versioned. In the MinIO console (admin UIs, `DEPLOYMENT.md` §5) open the bucket,
enable _Show deleted objects_, and restore the previous version; or with `mc`:
`mc ls --versions fd/<bucket>/<key>` then `mc cp --version-id <id> fd/<bucket>/<key> fd/<bucket>/<key>`.

### Weekly restore test

Cron runs `infra/scripts/restore-test.sh` every Wednesday 04:00 UTC and reports to the Uptime
Kuma push monitor. On a failure alert: read `/srv/flydesk/logs/restore-test.log`. "newest audit
row is …h old" means WAL archiving is stalled: `fd exec -u postgres postgres pgbackrest
--stanza=flydesk check` and `fd logs postgres | grep archive`. Fix the same day; RPO depends on it.

## Rotate field-encryption keys

Keys: `FIELD_ENCRYPTION_KEYS="1:<base64>,2:<base64>"`; new values are encrypted with
`FIELD_ENCRYPTION_ACTIVE_KEY`; every value records the key id it was written with, so old keys
keep decrypting until they are removed (ADR 0005). Rotate yearly, when someone with server access
leaves, or at once if a key may have leaked.

1. Generate the new key and store it offline **before** using it:
   `openssl rand -base64 32` → password manager entry "FlyDesk field key 2 (<env>)".
2. Add it, keeping the old one, and restart the readers first (so every process can decrypt key 2
   before anything writes with it):

   ```bash
   # /srv/flydesk/.env
   FIELD_ENCRYPTION_KEYS=1:<old>,2:<new>
   FIELD_ENCRYPTION_ACTIVE_KEY=1
   fd up -d api worker whatsapp-qr
   ```

3. Make it active and restart again:

   ```bash
   FIELD_ENCRYPTION_ACTIVE_KEY=2
   fd up -d api worker whatsapp-qr
   ```

   Check: sign in, open a record with an encrypted field, confirm it reads; the audit log shows no
   decryption errors.

4. Re-encrypt existing values with key 2: **the re-encryption job is not built yet (TBD).** Until
   it exists, key 1 stays in the keyring; new and updated values use key 2.
5. After re-encryption has finished and been verified, remove key 1 from the running keyring. Keep
   key 1 offline for as long as any backup encrypted with it is retained (monthly backups: 12
   months); restoring such a backup needs the old keyring.

Suspected leak: do steps 1–3 immediately, then treat it as an incident (who had access, what was
exposed), and prioritise the re-encryption job.

## Rotate other secrets

Edit `/srv/flydesk/.env`, then restart what uses the secret. Store the new value offline first.

| Secret                   | Also change                                                                       | Restart                                     |
| ------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------- |
| `POSTGRES_PASSWORD`      | `fd exec postgres psql -U flydesk -c "ALTER USER flydesk PASSWORD '<new>'"` first | `fd up -d pgbouncer api worker whatsapp-qr` |
| `REDIS_PASSWORD`         | –                                                                                 | `fd up -d redis api worker whatsapp-qr`     |
| `MINIO_APP_SECRET_KEY`   | `mc admin user add fd flydesk-app <new>` (overwrites)                             | `fd up -d api worker whatsapp-qr`           |
| `MINIO_ROOT_PASSWORD`    | –                                                                                 | `fd up -d minio`                            |
| `GRAFANA_ADMIN_PASSWORD` | change in Grafana too (the env only seeds the first start)                        | –                                           |
| `PGBACKREST_CIPHER_PASS` | cannot change for an existing repository: create a new repository path and stanza | –                                           |
| CI SSH key               | new key in `authorized_keys` and GitHub secrets, then remove the old key          | –                                           |

## First Founder account

Once per environment, after the first deploy. Pass the credentials on the command line, not in
`.env`; the password must be at least 12 characters and is changed at first login.

```bash
read -rs FOUNDER_INITIAL_PASSWORD && export FOUNDER_INITIAL_PASSWORD
FOUNDER_EMAIL=<founder email or staff ID> FOUNDER_NAME="<Founder name>" fd --profile migrate run --rm seed
unset FOUNDER_INITIAL_PASSWORD
```

The Founder signs in at `https://crm.mignasllc.com`, scans the Google Authenticator QR code, and
from then on uses email + password (plus a code on each new browser, ADR 0008).

## Onboard and offboard staff

Onboard (Founder, Owner, or a manager with `user.invite` for their team):

1. **Users → Add staff**: name, email, department, roles, and how they sign in the first time
   (ADR 0023):
   - **Temporary password** (default): shown once to you; hand it over. It never expires, and
     they must choose their own password at first sign-in.
   - **Invite link**: emailed (or shown to copy when email is not set up); valid for 30 days.
2. The new person scans the Google Authenticator QR code on first sign-in and sets a password.
3. Check: they appear as active in Users; the audit log shows the invite and first sign-in.
4. HR/Recruitment access is a separate grant (HR roles only); portal accounts are never staff.

Offboard (same day the person leaves; `user.offboard` over them):

1. **Users → (person) → Offboard**: disables the account, revokes all sessions and trusted
   devices, and records the reason in the audit log.
2. Reassign their open conversations, cases and tasks (their queues show in Users).
3. If they had server or GitHub access: remove their SSH key from
   `/home/deploy/.ssh/authorized_keys` and GitHub, rotate the secrets they could read
   ([Rotate other secrets](#rotate-other-secrets); field keys if they had `.env` access).

Lost phone / new phone: a manager with `user.offboard` over the person uses **Users → Reset
authenticator**. For the Founder (or if nobody can sign in):

```bash
fd --profile migrate run --rm seed node_modules/.bin/tsx src/reset-authenticator.ts <their email>
```

The next sign-in asks for a new QR code scan; the reset is audit-logged.

Forgotten password, or a temporary password lost before first use: **Users → New temporary
password** (same people as Reset authenticator). The old password stops working at once, the
person is signed out everywhere, and their authenticator stays.

### Create staff logins from a list

For many people at once (ADR 0023). Write a CSV with one person per line:
`login,full name,role[,department]`. The login is an email or a staff ID (ADR 0025), and the role is a role key or name from **Roles**
(`owner`, `Sales Manager`, `sales_executive`, ...) and the department defaults to the role's own.
Founder roles are refused and existing logins are skipped untouched.

```bash
umask 077
fd --profile migrate run --rm -T seed node_modules/.bin/tsx src/create-users.ts \
  < staff.csv > new-logins.csv
```

`new-logins.csv` holds `login,name,role,temporary_password` for each account made; problems
are printed on screen (exit code 1 if any line was skipped). Hand each person their password
privately, then delete the file (`shred -u new-logins.csv`). Each person picks their own password
and sets up Google Authenticator at first sign-in; the creation is audit-logged as the system.

## Import the Respond.io export

One-time copy of Respond.io contacts, chats, messages and files into Chats (ADR 0026). Safe to
run again: a second run adds only what is new.

The export on staging is Respond.io's Data export (CSV) in
`/opt/flydesk/migration/respondio-ui-export/` (contacts.csv, messages.csv, conversations.csv) and
the downloaded files with their `index.csv` in `/opt/flydesk/migration/respondio-media/`. Those
files are readable by root only, so the one-off run uses `--user root` (read-only mount). An API
export (`contacts.jsonl`, `messages/`, `media.jsonl`) works the same way without `--csv-timezone`.

1. Staff list: Respond.io names each chat's holder by their Respond.io email, and replies by a
   Respond.io user id. Put `/opt/flydesk/migration/respondio-assignees.csv` next to the export,
   one line per Respond.io staff member: their Respond.io email, then their FlyDesk email or
   staff ID. People with the same email in both need no line.

   ```csv
   respondio,flydesk
   lina@example.com,lina
   adam@mignasllc.com,adam@mignasllc.com
   ```

   User ids are worked out from conversations.csv (who held each contact's chat); a line with a
   user id instead of an email also works.

2. Dry run (changes nothing). Check the totals, especially "Messages per Respond.io channel", and
   that names, phones and first/last times in the report look right:

   ```bash
   docker compose -p flydesk run --rm --no-deps -T --user root \
     -v /opt/flydesk/migration:/import:ro \
     worker node dist/import-respondio.js /import/respondio-ui-export \
       --media /import/respondio-media --csv-timezone Asia/Dubai \
       --assignees /import/respondio-assignees.csv \
       --number "+971 58 543 4383" --channel <channel id> --dry-run \
     > /opt/flydesk/migration/respondio-dry-run.csv
   ```

   The log line "Not matched to a FlyDesk user" lists Respond.io emails and ids still missing from
   the staff list, with how often each appears; those chats and replies are imported with nobody
   as holder or sender.

3. `--csv-timezone`: the Data export's times carry no offset. Check one message: its time in
   the report (UTC) plus 4 hours must equal the time Respond.io shows for it in Dubai.
4. `--channel` keeps only the customer care number's Respond.io channel; messages on other
   channels are counted and listed, not imported.
5. Real run: the same command without `--dry-run`, writing to `respondio-import-report.csv`. It
   ends with "Check passed" or "CHECK FAILED" (exit code 1).
6. If FlyDesk had no such number, it was added as "Customer care" (not connected). Connect it in
   **Settings → WhatsApp connection → Edit number** (not Add number).
7. Closing notes from conversations.csv appear in the chat as "Closing note: …" at the time the
   chat was closed; they do not change the chat list preview.
8. Once FlyDesk receives the number itself, add `--until <time>` (UTC, for example
   `2026-01-15T09:30:00Z`) to every later run, the final one included: the time of the first customer
   message stored on the connected number, rounded later. To check it: the earliest `messages` row with direction `inbound` on that number's
   channel account (the raw webhook table is `webhook_inbox`). Each customer message from then on is
   checked against FlyDesk: one FlyDesk already received (same chat, kind and text, within 10
   minutes) is left out, and one the webhook missed is imported, so nothing is lost even if Meta
   did not deliver some. The totals line "Customer messages after --until" shows both counts; a
   high "missed" count means the webhook is not receiving everything (run Check again in Settings →
   WhatsApp connection). Staff replies sent from Respond.io are always imported, because WhatsApp
   never passes another app's sent messages to FlyDesk.
9. Final delta, just before Respond.io is cancelled: export Contacts, Conversations and Messages
   starting on or before the day of the previous export,
   up to the last Respond.io day, and run it with the same `--until`. Starting later would lose
   staff replies sent from Respond.io after that export. Keep the reports with the backups; they
   hold customer names and phones.

## WhatsApp by QR code

Service `whatsapp-qr` (ADR 0073): the worker image with `node dist/qr-main.js`. `/health` on port
4100 inside the container says whether it is active and how many phones are connected.
`fd logs whatsapp-qr` shows connections and failed sends, never message text.

| Settings or My WhatsApp says          | Do                                                                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| The connection service is not running | `fd up -d whatsapp-qr`, then its log                                                                               |
| The server could not reach WhatsApp   | Outbound 443 to `web.whatsapp.com` is blocked, or WhatsApp is down                                                 |
| Reconnecting for more than an hour    | Check that the phone is online and the server reaches `web.whatsapp.com:443`                                       |
| Logged out                            | The device was removed on the phone or by WhatsApp: scan again                                                     |
| WhatsApp limits this number           | Only replies go out. Wait; do not move the messages to another number                                              |
| Older chats are missing               | WhatsApp sends them only after a scan: unlink, then a new code on the same card; the log says `older chats copied` |
| A number was banned                   | Unlink it. Appeal inside the WhatsApp Business app                                                                 |

Stop everything at once: `fd stop whatsapp-qr`. Phones stay linked and waiting messages expire
after 3 hours. To log the phones out, unlink them in Settings first. Run one copy only; a second
one waits.

## Running the end-to-end tests

Locally (Playwright, `apps/web/e2e`), against the dev services:

```bash
docker compose -f infra/docker-compose.dev.yml up -d
pnpm build && pnpm db:migrate
FOUNDER_EMAIL=founder@demo.test FOUNDER_NAME="E2E Founder" \
  FOUNDER_INITIAL_PASSWORD="e2e founder password" pnpm db:seed   # on an empty database
pnpm --filter @flydesk/api dev          # API on :4000 (reads the root .env)
pnpm --filter @flydesk/web dev          # web on :3000, portal on my.localhost:3000
MAILPIT_URL=http://localhost:8025 pnpm test:e2e
```

Run the whole suite on a freshly seeded database: `phase0.spec.ts` sets up the Founder and saves
their sign-in to `apps/web/e2e/.state/` (ignored by git), and later specs such as
`phase1-whatsapp.spec.ts` sign in as the Founder from it.

`E2E_FOUNDER_EMAIL` / `E2E_FOUNDER_PASSWORD` override the default Founder credentials used by the
tests. CI (`.github/workflows/ci.yml`, job `e2e`) runs the same flow with the production build and
the standalone web server.
