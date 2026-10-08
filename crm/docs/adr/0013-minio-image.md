# 0013. MinIO container image from pgsty

- Status: accepted
- Date: 2026-09-26

## Context

The upstream `minio/minio` image stopped being published on Docker Hub, and MinIO now ships
source-only community releases.

## Decision

Use `pgsty/minio`, a community rebuild of the upstream releases, pinned by release tag and
overridable with `MINIO_IMAGE` in `.env`. Buckets, versioning, encryption and the least-privilege
app user are created by `infra/minio/minio-init.sh`, so the image can be swapped without data
changes.

## Consequences

We depend on a third-party rebuild; Dependabot and Trivy watch it. If it lapses, build MinIO from
source or move to another S3-compatible server behind the same variables.
