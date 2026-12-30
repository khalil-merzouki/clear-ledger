#!/usr/bin/env bash
set -euo pipefail
images=$(cd "$1" && pwd)
# Pinned release versions; no ignore-unfixed or blanket exceptions.
trivy() { docker run --rm -v "$PWD:/repo:ro" -v "$images:/images:ro" -v clearledger-trivy-cache:/root/.cache/ aquasec/trivy:0.77.0 "$@"; }
# Report every level, then gate HIGH/CRITICAL.
trivy fs --scanners vuln /repo
trivy fs --scanners vuln --severity HIGH,CRITICAL --exit-code 1 /repo
trivy config /repo/infra/terraform
for target in server view demo migrations; do
  gzip -dc "$images/$target.tar.gz" > "$images/$target.tar"
  trivy image --input "/images/$target.tar"
  trivy image --severity HIGH,CRITICAL --exit-code 1 --input "/images/$target.tar"
  rm "$images/$target.tar"
done
# Scan the checked-out tree, without leaking any matched values to the log.
docker run --rm -v "$PWD:/repo:ro" ghcr.io/gitleaks/gitleaks:v8.30.0 dir /repo --redact=100 --no-banner
