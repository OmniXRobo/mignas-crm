# PostgreSQL 16 + pgBackRest, for WAL archiving and base backups to S3-compatible storage.
# Built on the server (or in CI) and selected with POSTGRES_IMAGE in the host .env:
#   docker build -t flydesk-postgres:16-pgbackrest infra/pgbackrest
# Rebuild after changing pgbackrest.conf (it is copied in, not bind-mounted, so deploys that only
# change the release directory never restart Postgres).
# The Debian postgres image already has the PGDG apt repository, which ships pgbackrest.
ARG POSTGRES_IMAGE=postgres:16-bookworm
FROM ${POSTGRES_IMAGE}
RUN apt-get update \
 && apt-get install -y --no-install-recommends pgbackrest ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && install -d -o postgres -g postgres -m 0750 /var/spool/pgbackrest /var/log/pgbackrest /var/lib/pgbackrest /tmp/pgbackrest
COPY --chown=root:postgres --chmod=0640 pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
# The official entrypoint works unprivileged when the data directory already belongs to postgres
# (named volumes inherit the image's ownership), so the server never runs as root.
USER postgres
