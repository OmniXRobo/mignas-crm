# Deployment

Status: Phase 0 · 2026-09-26. Staging and production run the same Compose file
(`infra/docker-compose.yml`) on Contabo VPSs; the host `.env` decides which is which. Topology:
`ARCHITECTURE.md` §3–4. Day-2 procedures (deploy, rollback, restore, key rotation, staff):
`RUNBOOK.md`.

## 1. Server sizing

|                       | Production         | Staging                    |
| --------------------- | ------------------ | -------------------------- |
| vCPU / RAM            | **8 vCPU / 32 GB** | 4 vCPU / 8 GB              |
| Disk                  | **400 GB NVMe**    | 100–150 GB                 |
| OS                    | Ubuntu 24.04 LTS   | Ubuntu 24.04 LTS           |
| Data                  | real               | anonymised only            |
| Observability profile | on                 | optional (off saves ~5 GB) |

Why 8 vCPU / 32 GB for production:

- **Memory is the constraint, not CPU.** The container limits in `infra/docker-compose.yml` add up
  to ~24 GB for the application and data services and ~6 GB for the observability profile, leaving
  ~2 GB for the OS, Docker and short bursts:

  | Service          | Limit           | Why                                                                             |
  | ---------------- | --------------- | ------------------------------------------------------------------------------- |
  | postgres         | 10 GB           | `shared_buffers` 2.5 GB, the rest is work memory and page cache for the hot set |
  | clamav           | 3 GB            | signatures take ~1.3 GB and double briefly during the daily reload              |
  | api, worker      | 2 GB each       | Node heap + media processing (sharp/ffmpeg in the worker later)                 |
  | whatsapp-qr      | 1 GB            | open WhatsApp connections, one file at a time (ADR 0073)                        |
  | redis            | 2 GB            | `maxmemory 1536mb`, `noeviction` (BullMQ), AOF rewrite headroom                 |
  | minio            | 2 GB            |                                                                                 |
  | web              | 1 GB            | Next.js server                                                                  |
  | caddy, pgbouncer | 0.5 GB, 0.25 GB |                                                                                 |
  | observability    | ~6 GB           | Prometheus 1, Loki 1, GlitchTip + its Postgres 2, Grafana/Kuma 1, rest small    |

  16 GB would not fit Postgres, ClamAV and the observability stack together without swapping.

- **CPU:** steady load for ~20–50 staff is low (API p95 budget 300 ms). The spikes are Respond.io
  bulk import (M1), media transcoding, PDF generation and backups; 8 vCPU lets those run without
  hurting chat latency. Limits are ceilings, not reservations.
- **Disk (400 GB):** OS + images ~30 GB; Postgres data plus up to 12 GB of WAL/spool; pre-deploy
  dumps (last 10); Loki 30 days (~10–20 GB); Prometheus capped at 20 GB. The rest (~250 GB) is
  MinIO (documents, chat media re-hosted from Respond.io and Meta). This is an estimate that
  assumes a few thousand messages a day; re-estimate after Respond.io discovery (M0) gives real
  message and media counts. Alert at 75 % disk (Prometheus/node-exporter) and add Contabo block
  storage for MinIO before 85 %.
- **Staging (4 vCPU / 8 GB):** same stack with smaller Postgres settings in its `.env`
  (`PG_SHARED_BUFFERS=1GB`, `PG_EFFECTIVE_CACHE_SIZE=3GB`, `PG_MEMORY_LIMIT=3g`) and the
  observability profile off (or pointed at production's Uptime Kuma).

## 2. DNS

All records in the `mignasllc.com` zone. `<PROD_IP>` / `<STAGING_IP>` are the VPS IPv4 (and
AAAA for IPv6 if enabled on the VPS). Use a low TTL (300) until launch.

| Name                                                        | Type     | Value                       | Served by                                                                          |
| ----------------------------------------------------------- | -------- | --------------------------- | ---------------------------------------------------------------------------------- |
| `crm`                                                       | A / AAAA | `<PROD_IP>`                 | Caddy → web; `/api/*` → api (staff app)                                            |
| `my`                                                        | A / AAAA | `<PROD_IP>`                 | Caddy → web; `/api/*` → api (client portal)                                        |
| `api`                                                       | A / AAAA | `<PROD_IP>`                 | Caddy → api, only `/api/v1/webhooks/*` and `/api/v1/health*` (everything else 404) |
| `files`                                                     | A / AAAA | `<PROD_IP>`                 | Caddy → MinIO (presigned URLs only, sandboxed CSP)                                 |
| `careers`                                                   | A / AAAA | `<PROD_IP>`                 | Caddy → web; `/api/*` → api                                                        |
| `status`                                                    | A / AAAA | `<PROD_IP>`                 | Caddy → Uptime Kuma public status page only                                        |
| `crm.staging`, `my.staging`, `api.staging`, `files.staging` | A        | `<STAGING_IP>`              | same, on staging                                                                   |
| `@`                                                         | CAA      | `0 issue "letsencrypt.org"` | restricts who may issue certificates                                               |

Caddy obtains Let's Encrypt certificates automatically once the records resolve and ports 80/443
are open. A status page on the same server goes down with it; move `status` to an external
Uptime Kuma or hosted monitor later if that matters.

E-mail authentication for system mail (placeholders until the SMTP provider is chosen; do not
remove records the company mailbox already uses):

| Name                    | Type        | Value                                                                                                                                |
| ----------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `@`                     | TXT         | `v=spf1 include:<smtp-provider-spf-domain> include:<existing-mail-provider> ~all` (one SPF record only; merge with the existing one) |
| `<selector>._domainkey` | TXT / CNAME | DKIM key published by the SMTP provider                                                                                              |
| `_dmarc`                | TXT         | `v=DMARC1; p=none; rua=mailto:dmarc@mignasllc.com` then `p=quarantine`, then `p=reject` once reports are clean                       |

## 3. First-time server setup

Do this for staging first, then production.

1. **Order the VPS** (Ubuntu 24.04), add your SSH public key in the Contabo panel, note the IP.
2. **DNS** records from §2.
3. **Harden the server** (as root, once; safe to re-run):

   ```bash
   scp infra/scripts/harden-server.sh root@<IP>:/root/
   ssh root@<IP> 'DEPLOY_SSH_PUBKEY="$(cat)" ADMIN_CIDR="<office-ip>/32" bash /root/harden-server.sh' < ~/.ssh/id_ed25519.pub
   ```

   It creates the `deploy` user (SSH keys only, docker group), disables root and password login,
   configures UFW (22 from `ADMIN_CIDR` or rate-limited, 80/tcp, 443/tcp, 443/udp), fail2ban,
   unattended security upgrades, sysctl settings, a swap file, Docker Engine from Docker's apt
   repository and `/srv/flydesk/{releases,backups,logs,state}`. **Before closing the root session,
   log in as `deploy` from a second terminal.**

4. **Optional WireGuard for admin access**: install `wireguard`, create `wg0` (e.g. `10.8.0.1/24`),
   re-run the hardening script with `WIREGUARD_PORT=51820` (and `ADMIN_CIDR=10.8.0.0/24` to allow
   SSH only over the tunnel), then set `ADMIN_BIND_IP=10.8.0.1` in `.env`. Without WireGuard keep
   `ADMIN_BIND_IP=127.0.0.1` and use SSH tunnels (§5).
5. **Create `/srv/flydesk/.env`** from `.env.example` (as `deploy`): replace every `CHANGE-ME`,
   set the host names, `GHCR_OWNER` (lower-case GitHub owner), `COMPOSE_PROFILES=observability` on
   production, `BUSINESS_PROFILE` if the business uses one (it only counts on the first
   deploy, whose seed creates the feature flags), then `chmod 600 /srv/flydesk/.env`. `deploy.sh` refuses to run if the file is
   readable by anyone else.
6. **GitHub** (Settings → Environments): create `staging` and `production`; give `production`
   required reviewers (the Founder). Secrets:

   | Secret                                                                               | Where            | Value                                                                                         |
   | ------------------------------------------------------------------------------------ | ---------------- | --------------------------------------------------------------------------------------------- |
   | `STAGING_HOST`, `STAGING_USER`, `STAGING_SSH_KEY`, `STAGING_KNOWN_HOSTS`             | `staging` env    | IP, `deploy`, a dedicated ed25519 private key for CI, output of `ssh-keyscan -t ed25519 <IP>` |
   | `PRODUCTION_HOST`, `PRODUCTION_USER`, `PRODUCTION_SSH_KEY`, `PRODUCTION_KNOWN_HOSTS` | `production` env | same for production                                                                           |

   Add the CI public key to `/home/deploy/.ssh/authorized_keys` (re-run the hardening script with
   both keys in `DEPLOY_SSH_PUBKEY`). Image pulls use the workflow's short-lived `GITHUB_TOKEN`;
   no registry password is stored on the server.

   **One server only:** skip the `staging` environment and set the repository variable
   `SKIP_STAGING=true` (Settings → Secrets and variables → Actions → Variables); releases then go
   straight to the `production` approval.

   **Release on merge:** every merge to `main` that changes `crm/` also builds a release named
   `v0.1.<run number>` and deploys it after the same `production` approval. Set the repository
   variable `RELEASE_ON_MERGE=false` to release from tags only.

7. **First release**: push a tag (`git tag v0.1.0 && git push origin v0.1.0`). The release
   workflow builds and pushes `ghcr.io/<owner>/flydesk-{api,web,worker,migrate}:v0.1.0`, deploys
   to staging, then waits for approval before production.
8. **First Founder account** (once per environment): see `RUNBOOK.md` "First Founder account".
9. **Backups**: enable pgBackRest (§7) before any real data lands on production.
10. **Monitoring**: open Uptime Kuma (§5), create monitors for `https://crm…/api/v1/health/ready`,
    `https://my…/`, `https://api…/api/v1/health`, and a _Push_ monitor for the weekly restore test
    (put its URL in `RESTORE_TEST_PUSH_URL`). In GlitchTip create the first user with
    `fd exec glitchtip ./manage.py createsuperuser` (open sign-up is disabled).

## 4. Compose layout

| Profile         | Services                                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| (default)       | caddy, web, api, worker, whatsapp-qr, postgres, pgbouncer, redis, minio, minio-init (one-shot), clamav                                |
| `migrate`       | migrate (`prisma migrate deploy`, direct to Postgres), seed (idempotent)                                                              |
| `observability` | prometheus, node-exporter, grafana, loki, alloy, docker-socket-proxy, uptime-kuma, glitchtip (+ glitchtip-postgres, glitchtip-valkey) |

- Networks: `edge` (Caddy ↔ web/api/MinIO/status), `backend` (internal, no internet: databases),
  `egress` (worker, whatsapp-qr and freshclam outbound), `obs`, `glitchtip` (internal).
- Only Caddy publishes public ports: 80/tcp, 443/tcp, 443/udp (HTTP/3). Admin UIs publish on
  `ADMIN_BIND_IP` only. Postgres, PgBouncer, Redis and the MinIO API are never published. Docker
  publishes ports around UFW, so never bind anything else to `0.0.0.0`.
- API and worker connect through PgBouncer (transaction pooling); migrations and the seed connect
  to Postgres directly.
- App containers run as the unprivileged `node` user with a read-only root filesystem,
  `no-new-privileges`, all capabilities dropped and an init process.
- Chat files: the API and worker store them in MinIO's `flydesk-media` bucket (created by
  minio-init) with the `MINIO_APP_*` keys (`S3_*` in the service environment) and scan them with
  `clamav` (`CLAMAV_HOST`). If ClamAV is configured but down, uploads are refused. The API image
  includes ffmpeg for voice notes. Caddy's `Permissions-Policy` must allow `microphone=(self)` and
  `geolocation=(self)` for voice recording, calls and "use my location".
- `whatsapp-qr` (ADR 0073) starts with the stack and does nothing until QR numbers are switched on
  in Settings > WhatsApp. It needs outbound 443 only. Never scale it above one.
- WhatsApp calls need nothing extra on the server: the browser talks to Meta's media servers
  directly. `WEBRTC_ICE_SERVERS` can add a TURN server later for networks that block UDP.
- Live updates (ADR 0020): the API reads `REDIS_URL` (the same Redis as the worker) and streams
  `GET /api/v1/live` as Server-Sent Events. The reverse proxy must not buffer `/api/*`
  (Caddy: `flush_interval -1`).
- WhatsApp templates (ADR 0019): tick the `message_template_status_update` webhook field in the
  Meta app next to `messages` and `calls`, so approvals and rejections show at once.
- `infra/scripts/fd` wraps `docker compose` for the running release:
  `sudo ln -s /srv/flydesk/current/infra/scripts/fd /usr/local/bin/fd`, then `fd ps`,
  `fd logs -f api`.

Images: `ghcr.io/<owner>/flydesk-api` (runtime), `flydesk-migrate` (same Dockerfile, `migrate`
target: Prisma CLI, migrations, seed and maintenance scripts), `flydesk-web`, `flydesk-worker`.
All are multi-stage builds (turbo prune → `pnpm fetch` → offline install → build → `pnpm deploy
--prod`) on `node:22-alpine`, with a `HEALTHCHECK`.

Third-party image notes (each needs an ADR, see the list at the end):

- **MinIO**: MinIO Inc. no longer publishes community images (`minio/minio` is gone from Docker
  Hub). Compose uses `pgsty/minio`, the Pigsty project's maintained AGPLv3 build of the same
  server, pinned by release tag and overridable with `MINIO_IMAGE`.
- **Promtail → Alloy**: Promtail reached end of life; Grafana Alloy ships the logs to Loki
  instead (`infra/alloy/config.alloy`), reading Docker through a read-only socket proxy.

## 5. Admin UIs (never public)

| UI                  | Port on `ADMIN_BIND_IP` |
| ------------------- | ----------------------- |
| Grafana             | 3001                    |
| Uptime Kuma (admin) | 3002                    |
| GlitchTip           | 8000                    |
| Prometheus          | 9090                    |
| MinIO console       | 9001                    |

With `ADMIN_BIND_IP=127.0.0.1`, open an SSH tunnel and browse to `http://localhost:<port>`:

```bash
ssh -N -L 3001:127.0.0.1:3001 -L 3002:127.0.0.1:3002 -L 8000:127.0.0.1:8000 \
    -L 9090:127.0.0.1:9090 -L 9001:127.0.0.1:9001 deploy@<server>
```

With WireGuard, browse to `http://10.8.0.1:<port>` while connected.

## 6. Secrets

- **Where they live:** only in `/srv/flydesk/.env` on each server (mode 600, owner `deploy`) and in
  GitHub environment secrets (SSH access only). Never in git: `.env*` is git-ignored except
  `.env.example`, and gitleaks runs in CI.
- **Least privilege:** each container receives only the variables it needs (no `env_file:`). `minio-init`
  creates a MinIO user limited to the FlyDesk buckets for the apps; they never get the root user.
- **Offline copies (critical):** keep `FIELD_ENCRYPTION_KEYS`, `PGBACKREST_CIPHER_PASS` and
  `MINIO_KMS_SECRET_KEY` in the Founder's password manager and a sealed offline copy. Without them
  encrypted fields, backups and stored files cannot be read. Keep old field-encryption keys as long
  as any backup that used them is retained (12 months).
- **Generation:** `openssl rand -hex 32` for passwords that appear in URLs; `openssl rand -base64 32`
  for each field-encryption key.
- **Rotation:** `RUNBOOK.md` "Rotate field-encryption keys" and "Rotate other secrets".
- Operators who can SSH as `deploy` can read every secret (docker group is root-equivalent): keep
  that group to the Founder and CI.

## 7. Deploy and rollback

`.github/workflows/release.yml` on a `v*` tag:

1. Build each image, scan it with Trivy (fails on fixable CRITICAL), then push with SBOM, max
   provenance and a GitHub build-provenance attestation.
2. `deploy-staging`: upload `infra/` to `/srv/flydesk/releases/<tag>/`, log in to GHCR with the
   job token, run `infra/scripts/deploy.sh <tag>`, log out.
3. `deploy-production`: same, after approval on the `production` environment.

`deploy.sh` (locks against concurrent runs, logs to `/srv/flydesk/logs/deploy.log`):

1. Validates `.env` (mode 600) and the Compose file; pulls images.
2. Starts the data services and waits for them to be healthy.
3. **Pre-migration backup**: `pg_dump -Fc` to `/srv/flydesk/backups/predeploy-<time>-<old>-to-<new>.dump`,
   verified with `pg_restore --list` (last 10 kept); plus a pgBackRest incremental when WAL
   archiving is on. Any failure stops the deploy.
4. `minio-init` (buckets, versioning, SSE, app user), `migrate`, then the idempotent `seed`.
   A failed migration stops here with the old release still serving.
5. `up -d`, then waits (`HEALTH_TIMEOUT`, default 180 s) for api, web, worker and caddy to be
   healthy and `/api/v1/health/ready` to pass. `whatsapp-qr` only gives a warning.
6. Healthy: records the tag in `state/current_tag` and `IMAGE_TAG` in `.env`, points
   `/srv/flydesk/current` at the release, prunes old releases and images.
   Unhealthy: restarts the previous release's images and exits non-zero.

Migrations must be backward compatible with the previous release (expand → migrate → contract);
rollback never reverts the schema. Manual deploy or redeploy of a tag already on the server:
`/srv/flydesk/releases/<tag>/infra/scripts/deploy.sh <tag>`. Manual rollback: `RUNBOOK.md`.

## 8. Backups

| What                   | How                                                               | Where                                                   | Retention                     |
| ---------------------- | ----------------------------------------------------------------- | ------------------------------------------------------- | ----------------------------- |
| Postgres, continuous   | pgBackRest WAL archiving (`archive_timeout` 60 s → RPO ≈ 1–2 min) | Contabo Object Storage, encrypted client-side (AES-256) | PITR window ≈ 4 weeks         |
| Postgres, base backups | weekly full + daily differential (repo1), monthly full (repo2)    | same bucket, two paths                                  | 7 daily, 4 weekly, 12 monthly |
| Postgres, pre-deploy   | `pg_dump -Fc` in `deploy.sh`                                      | `/srv/flydesk/backups` on the server                    | last 10                       |
| MinIO objects          | bucket versioning (on by default) + offsite mirror                | server + offsite bucket                                 | versions per lifecycle policy |
| Secrets                | offline copies (§6)                                               | password manager + sealed copy                          | as long as backups exist      |

The 7/4/12 policy in pgBackRest terms (`infra/pgbackrest/pgbackrest.conf`): repo1 keeps 4 full
backups (one per week) and the 7 newest differentials, with all WAL between them; repo2 keeps 12
monthly fulls and only the WAL needed to make each one consistent.

Enable pgBackRest (once per server, after creating a dedicated bucket and access key in Contabo
Object Storage):

1. Fill `PGBACKREST_S3_*` and `PGBACKREST_CIPHER_PASS` in `.env` (store the passphrase offline).
2. Build the Postgres image with pgBackRest and switch to it:

   ```bash
   docker build -t flydesk-postgres:16-pgbackrest /srv/flydesk/current/infra/pgbackrest
   # .env: POSTGRES_IMAGE=flydesk-postgres:16-pgbackrest
   fd up -d postgres
   ```

3. Create the stanza and check the repository: `fd exec -u postgres postgres pgbackrest --stanza=flydesk stanza-create`
   then `... pgbackrest --stanza=flydesk check` (this fails until archiving is on; that is expected
   before step 4).
4. Turn archiving on: `.env` `PG_ARCHIVE_MODE=on` (the default `PG_ARCHIVE_COMMAND` pushes with
   pgBackRest), `fd up -d postgres` (restart), then `... pgbackrest --stanza=flydesk check` must pass.
5. First full backups: `... pgbackrest --stanza=flydesk --repo=1 --type=full backup` and the same
   with `--repo=2`.
6. Install the schedule: `crontab -e` as `deploy`, paste `infra/pgbackrest/crontab` (daily/weekly/
   monthly backups and the weekly restore test).
7. Run `infra/scripts/restore-test.sh` once by hand and confirm `RESTORE TEST PASSED`.

MinIO offsite copy (until MinIO site replication is set up): a nightly
`mc mirror --overwrite --preserve fd/<bucket> offsite/<bucket>` per bucket from a one-off
container on the `backend` network, with the offsite bucket's credentials; bucket names in
`MINIO_BUCKETS`. This is not automated yet; track it in `PROGRESS.md`.

Restore test: `infra/scripts/restore-test.sh` restores the newest pgBackRest backup plus WAL
(or `--dump [file]` for a pre-deploy dump) into a throwaway container that can never archive to
the repository, then checks migrations, organizations, users and the age of the newest audit row
(stale WAL archiving fails the test). It reports to `RESTORE_TEST_PUSH_URL` so a missed or failed
weekly run raises an alert. Targets: RPO ≤ 15 min, RTO ≤ 2 h.

## 9. Local development

```bash
cp .env.example .env
docker compose -f infra/docker-compose.dev.yml up -d   # postgres, pgbouncer, redis, minio, clamav, mailpit
pnpm install && pnpm db:migrate && pnpm db:seed && pnpm dev
```

Dev ports are bound to 127.0.0.1 and can be moved with `DEV_POSTGRES_PORT`, `DEV_REDIS_PORT`,
etc. Mailpit UI: <http://localhost:8025>. MinIO console: <http://localhost:9001>
(`flydesk` / `flydesk-dev-secret`). ClamAV needs a few minutes on first start to load signatures.

## 10. ADRs to write

- MinIO image source (`pgsty/minio`) now that upstream images are discontinued.
- Grafana Alloy instead of Promtail (end of life).
- Separate `flydesk-migrate` image for migrations, seed and maintenance scripts.
