#!/usr/bin/env bash
# FlyDesk deploy: pull images → pre-migration backup → migrate → up → health check → rollback on failure.
#
# Usage (on the server, as the deploy user; normally invoked by .github/workflows/release.yml):
#   /srv/flydesk/releases/<tag>/infra/scripts/deploy.sh <image-tag>
#
# Layout on the server
#   /srv/flydesk/.env                 secrets and settings (chmod 600)
#   /srv/flydesk/releases/<tag>/      infra/ of each release (uploaded by CI)
#   /srv/flydesk/current -> releases/<tag>   the running release
#   /srv/flydesk/state/current_tag    image tag of the running release
#   /srv/flydesk/backups/             pre-deploy pg_dump files (last KEEP_DUMPS kept)
#
# Migrations are applied before the new containers start, so they must be backward compatible with
# the previous release (expand → migrate → contract). Rollback restores the previous images only; it
# never reverts the schema. If a migration itself fails, nothing is restarted and the old release
# keeps running; see docs/RUNBOOK.md "Rollback" for restoring the pre-deploy dump.
#
# Environment overrides: FLYDESK_ROOT, ENV_FILE, HEALTH_TIMEOUT (s), KEEP_DUMPS, KEEP_RELEASES,
# SKIP_BACKUP=1 (only for the very first deploy of an empty database), SKIP_PULL=1 (images were
# loaded onto the host by other means).
set -Eeuo pipefail

TAG="${1:-}"
[[ -n "$TAG" ]] || { echo "usage: $0 <image-tag>" >&2; exit 2; }
[[ "$TAG" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "invalid image tag: $TAG" >&2; exit 2; }

FLYDESK_ROOT="${FLYDESK_ROOT:-/srv/flydesk}"
ENV_FILE="${ENV_FILE:-$FLYDESK_ROOT/.env}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-180}"
KEEP_DUMPS="${KEEP_DUMPS:-10}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
STATE_FILE="$FLYDESK_ROOT/state/current_tag"
BACKUP_DIR="$FLYDESK_ROOT/backups"
LOG_DIR="$FLYDESK_ROOT/logs"
RELEASE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$RELEASE_DIR/infra/docker-compose.yml"

mkdir -p "$BACKUP_DIR" "$LOG_DIR" "$(dirname "$STATE_FILE")"
exec > >(tee -a "$LOG_DIR/deploy.log") 2>&1

ts() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { printf '[%s] %s\n' "$(ts)" "$*"; }
die() { log "ERROR: $*"; exit 1; }

# Compose for a given release dir and tag. Shell IMAGE_TAG overrides the value in .env.
compose_at() {
  local dir="$1" tag="$2"
  shift 2
  IMAGE_TAG="$tag" docker compose -f "$dir/infra/docker-compose.yml" --env-file "$ENV_FILE" "$@"
}
compose() { compose_at "$RELEASE_DIR" "$TAG" "$@"; }

env_value() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }

# Keep IMAGE_TAG in .env equal to the running release, so a manual `docker compose up -d` never
# swaps images unexpectedly. Edits in place (mode and owner unchanged).
set_env_tag() {
  if grep -qE '^IMAGE_TAG=' "$ENV_FILE"; then
    sed -i -E "s|^IMAGE_TAG=.*$|IMAGE_TAG=$1|" "$ENV_FILE"
  else
    printf 'IMAGE_TAG=%s\n' "$1" >>"$ENV_FILE"
  fi
}

# One run at a time.
exec 9>"$FLYDESK_ROOT/state/deploy.lock"
flock -n 9 || die "another deploy is running"

log "deploy $TAG from $RELEASE_DIR"

# ── Preflight ───────────────────────────────────────────────────────────────
[[ -f "$ENV_FILE" ]] || die "missing $ENV_FILE (copy .env.example, fill it, chmod 600)"
perms="$(stat -c '%a' "$ENV_FILE")"
[[ "$perms" == "600" || "$perms" == "400" ]] || die "$ENV_FILE has mode $perms; run: chmod 600 $ENV_FILE"
[[ -f "$COMPOSE_FILE" ]] || die "missing $COMPOSE_FILE"
compose config --quiet || die "compose config invalid"

PREV_TAG="$(cat "$STATE_FILE" 2>/dev/null || true)"
PREV_DIR="$(readlink -f "$FLYDESK_ROOT/current" 2>/dev/null || true)"
log "previous release: ${PREV_TAG:-none} (${PREV_DIR:-none})"
PG_USER="$(env_value POSTGRES_USER)"; PG_USER="${PG_USER:-flydesk}"
PG_DB="$(env_value POSTGRES_DB)"; PG_DB="${PG_DB:-flydesk}"

# ── Pull ────────────────────────────────────────────────────────────────────
if [[ "${SKIP_PULL:-0}" == "1" ]]; then
  log "SKIP_PULL=1: using images already on this host"
else
  # A dropped connection to the registry (e.g. "connection reset by peer") is retried: layers
  # already downloaded are kept, so each try only fetches what is missing. Nothing has changed on
  # the server yet if all tries fail; the previous release keeps running.
  log "pulling images"
  for try in 1 2 3 4 5; do
    if compose --profile migrate pull --quiet --ignore-buildable; then break; fi
    [[ $try -lt 5 ]] || die "could not pull the images after 5 tries. The previous release is still running."
    log "pull failed (try $try of 5); retrying in $((try * 15)) s"
    sleep $((try * 15))
  done
fi

# ── Data services ───────────────────────────────────────────────────────────
log "starting data services"
compose up -d --wait --wait-timeout 180 postgres pgbouncer redis minio
compose up -d clamav   # first signature download can take minutes; not waited on

# ── Pre-migration backup ────────────────────────────────────────────────────
if [[ "${SKIP_BACKUP:-0}" == "1" ]]; then
  log "SKIP_BACKUP=1: no pre-migration backup"
else
  dump="$BACKUP_DIR/predeploy-$(date -u +%Y%m%dT%H%M%SZ)-${PREV_TAG:-none}-to-$TAG.dump"
  log "pre-migration backup → $dump"
  umask 077
  compose exec -T postgres pg_dump -U "$PG_USER" -d "$PG_DB" --format=custom --compress=6 >"$dump.partial" \
    || { rm -f "$dump.partial"; die "pg_dump failed; not deploying"; }
  # Verify the archive is readable before trusting it.
  compose exec -T postgres pg_restore --list <"$dump.partial" >/dev/null \
    || { rm -f "$dump.partial"; die "backup verification failed; not deploying"; }
  mv "$dump.partial" "$dump"
  log "backup ok ($(du -h "$dump" | cut -f1))"
  # When WAL archiving is on, also take a pgBackRest incremental into the PITR repository.
  if [[ "$(env_value PG_ARCHIVE_MODE)" == "on" ]]; then
    log "pgBackRest incremental backup (repo1)"
    compose exec -T -u postgres postgres pgbackrest --stanza=flydesk --repo=1 --type=incr backup \
      || die "pgBackRest backup failed; not deploying"
  fi
  # shellcheck disable=SC2012 # file names are generated by this script
  ls -1t "$BACKUP_DIR"/predeploy-*.dump 2>/dev/null | tail -n +"$((KEEP_DUMPS + 1))" | xargs -r rm -f
fi

# ── Buckets and migrations ──────────────────────────────────────────────────
log "minio-init (idempotent)"
compose run --rm minio-init
log "prisma migrate deploy"
if ! compose --profile migrate run --rm migrate; then
  die "migration failed. The previous release is still running. Check the output above; if the schema is half-applied, restore the pre-deploy dump (docs/RUNBOOK.md)."
fi
# The seed is idempotent: it adds new default roles and feature flags and never overwrites edits.
# FOUNDER_* are deliberately not passed here (first-run only, see docs/RUNBOOK.md).
log "seed (idempotent)"
FOUNDER_EMAIL='' FOUNDER_NAME='' FOUNDER_INITIAL_PASSWORD='' compose --profile migrate run --rm seed \
  || die "seed failed. The previous release is still running."

# ── Roll out ────────────────────────────────────────────────────────────────
log "starting application containers"
compose up -d

# ── Health ──────────────────────────────────────────────────────────────────
healthy() {
  local dir="$1" tag="$2" svc state
  for svc in api web worker caddy; do
    state="$(compose_at "$dir" "$tag" ps --format '{{.Health}}' "$svc" 2>/dev/null | head -n1)"
    [[ "$state" == "healthy" ]] || return 1
  done
  # Readiness includes the database round trip.
  compose_at "$dir" "$tag" exec -T api node -e \
    "fetch('http://127.0.0.1:4000/api/v1/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" \
    >/dev/null 2>&1
}

wait_healthy() {
  local dir="$1" tag="$2" deadline=$((SECONDS + HEALTH_TIMEOUT))
  while ((SECONDS < deadline)); do
    if healthy "$dir" "$tag"; then return 0; fi
    sleep 5
  done
  return 1
}

log "waiting up to ${HEALTH_TIMEOUT}s for api, web, worker, caddy to be healthy and /api/v1/health/ready to pass"
if wait_healthy "$RELEASE_DIR" "$TAG"; then
  echo "$TAG" >"$STATE_FILE"
  ln -sfn "$RELEASE_DIR" "$FLYDESK_ROOT/current"
  set_env_tag "$TAG"
  log "deploy $TAG healthy"
  # An optional channel: trouble there is reported and does not roll the release back.
  [[ "$(compose ps --format '{{.Health}}' whatsapp-qr 2>/dev/null | head -n1)" == "healthy" ]] \
    || log "WARN: whatsapp-qr is not healthy (fd logs whatsapp-qr); QR WhatsApp numbers may be offline"
  staff_host="$(env_value STAFF_HOST)"
  if [[ -n "$staff_host" ]] && curl -fsS --max-time 10 --resolve "$staff_host:443:127.0.0.1" 2>/dev/null \
    "https://$staff_host/api/v1/health/ready" >/dev/null; then
    log "edge check https://$staff_host/api/v1/health/ready ok"
  else
    log "WARN: edge check through Caddy failed (DNS/certificate not ready yet?)"
  fi
  # Housekeeping: old releases and dangling images.
  # shellcheck disable=SC2012 # release dirs are image tags ([A-Za-z0-9._-])
  ls -1dt "$FLYDESK_ROOT"/releases/*/ 2>/dev/null | tail -n +"$((KEEP_RELEASES + 1))" | while read -r d; do
    [[ "$(readlink -f "$d")" == "$(readlink -f "$FLYDESK_ROOT/current")" ]] || rm -rf "$d"
  done
  docker image prune -f --filter "until=168h" >/dev/null || true
  exit 0
fi

log "deploy $TAG NOT healthy"
compose ps
compose logs --tail 80 api web worker whatsapp-qr || true

if [[ -z "$PREV_TAG" || -z "$PREV_DIR" || ! -d "$PREV_DIR" ]]; then
  die "no previous release to roll back to"
fi
log "rolling back to $PREV_TAG ($PREV_DIR)"
compose_at "$PREV_DIR" "$PREV_TAG" up -d
if wait_healthy "$PREV_DIR" "$PREV_TAG"; then
  set_env_tag "$PREV_TAG"
  log "rollback to $PREV_TAG healthy. Schema changes from $TAG remain applied (they must be backward compatible)."
else
  log "ROLLBACK UNHEALTHY: manual intervention required (docs/RUNBOOK.md)"
fi
exit 1
