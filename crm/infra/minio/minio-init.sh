#!/usr/bin/env bash
# Idempotent MinIO bootstrap, run by the one-shot `minio-init` compose service.
# - creates the private buckets listed in MINIO_BUCKETS (space-separated), with versioning
# - optionally turns on SSE-S3 default encryption (MINIO_ENABLE_SSE=true, needs MINIO_KMS_SECRET_KEY on the server)
# - creates a least-privilege user (MINIO_APP_ACCESS_KEY) limited to those buckets, so the apps never use root
set -euo pipefail

: "${MINIO_URL:?}" "${MINIO_ROOT_USER:?}" "${MINIO_ROOT_PASSWORD:?}"
: "${MINIO_APP_ACCESS_KEY:?}" "${MINIO_APP_SECRET_KEY:?}" "${MINIO_BUCKETS:?}"

export MC_CONFIG_DIR=/tmp/.mc
mc alias set fd "$MINIO_URL" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null

resources=()
for bucket in $MINIO_BUCKETS; do
  echo "bucket: $bucket"
  mc mb --ignore-existing "fd/$bucket"
  mc anonymous set private "fd/$bucket" >/dev/null
  mc version enable "fd/$bucket" >/dev/null
  if [ "${MINIO_ENABLE_SSE:-false}" = "true" ]; then
    mc encrypt set sse-s3 "fd/$bucket" >/dev/null
  fi
  resources+=("\"arn:aws:s3:::$bucket\"" "\"arn:aws:s3:::$bucket/*\"")
done

policy=/tmp/flydesk-app-policy.json
joined=$(IFS=,; echo "${resources[*]}")
cat >"$policy" <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "s3:GetBucketLocation", "s3:ListBucket", "s3:ListBucketVersions",
        "s3:GetObject", "s3:GetObjectVersion", "s3:PutObject", "s3:DeleteObject",
        "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"
      ],
      "Resource": [$joined]
    }
  ]
}
JSON

mc admin policy create fd flydesk-app "$policy" >/dev/null
if mc admin user info fd "$MINIO_APP_ACCESS_KEY" >/dev/null 2>&1; then
  echo "user: $MINIO_APP_ACCESS_KEY exists (secret left unchanged)"
else
  mc admin user add fd "$MINIO_APP_ACCESS_KEY" "$MINIO_APP_SECRET_KEY" >/dev/null
  echo "user: $MINIO_APP_ACCESS_KEY created"
fi
mc admin policy attach fd flydesk-app --user "$MINIO_APP_ACCESS_KEY" >/dev/null 2>&1 || true
echo "minio-init done"
