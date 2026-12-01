#!/usr/bin/env bash
# Upload a local PheMesh release (and optional warmed plot cache) to S3
# so an ECS Fargate one-off sync task can mirror it onto EFS and seal release-manifest.json.
#
# Usage:
#   ./deploy/aws-fargate/sync-to-s3.sh <s3-bucket> <release-id> [--data-dir ./data] [--cache-dir ./.next/cache/pheweb-scans] [--dryrun]
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <s3-bucket> <release-id> [--data-dir ./data] [--cache-dir ./.next/cache/pheweb-scans] [--dryrun]" >&2
  exit 1
fi

BUCKET="$1"
RELEASE_ID="$2"
shift 2

DATA_DIR="./data"
CACHE_DIR="./.next/cache/pheweb-scans"
EXTRA_FLAGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --data-dir)
      DATA_DIR="$2"
      shift 2
      ;;
    --cache-dir)
      CACHE_DIR="$2"
      shift 2
      ;;
    --dryrun)
      EXTRA_FLAGS+=(--dryrun)
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "${DATA_DIR}/pheno-list.json" ]]; then
  echo "Error: ${DATA_DIR}/pheno-list.json not found. Pass --data-dir pointing to a valid PheMesh release." >&2
  exit 1
fi

PREFIX="releases/${RELEASE_ID}"
echo "==> Uploading ${DATA_DIR} -> s3://${BUCKET}/${PREFIX}/data/"
# Exclude .ingest-work scratch files and local release-manifest.json (re-sealed directly on EFS so ctimeMs matches).
aws s3 sync "${DATA_DIR}" "s3://${BUCKET}/${PREFIX}/data/" \
  --exclude ".ingest-work/*" \
  --exclude "release-manifest.json" \
  --exclude ".DS_Store" \
  --exclude "*/.DS_Store" \
  ${EXTRA_FLAGS[@]+"${EXTRA_FLAGS[@]}"}

if [[ -d "${CACHE_DIR}" ]]; then
  echo "==> Uploading warm plot cache ${CACHE_DIR} -> s3://${BUCKET}/${PREFIX}/pheweb-scans/"
  aws s3 sync "${CACHE_DIR}" "s3://${BUCKET}/${PREFIX}/pheweb-scans/" \
    --exclude ".DS_Store" \
    --exclude "*/.DS_Store" \
    --exclude "*.lock" \
    ${EXTRA_FLAGS[@]+"${EXTRA_FLAGS[@]}"}
else
  echo "==> Skipping warm plot cache (${CACHE_DIR} not found)."
fi

echo "==> Done. Next: run the phemesh-release-sync ECS Fargate task to sync S3 -> EFS and seal release-manifest.json."
