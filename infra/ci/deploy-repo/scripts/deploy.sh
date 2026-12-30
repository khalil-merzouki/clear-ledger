#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$1" && pwd)
# Only an isolated runner may run this. Keep its credentials and state outside the checkout.
[[ -f /etc/clearledger-local-runner && "$CLEARLEDGER_RUN_DIR" == /var/lib/clearledger/run ]]
[[ "$SOURCE_SHA" =~ ^[0-9a-f]{40}$ && $(git -C "$root" rev-parse HEAD) == "$SOURCE_SHA" ]]
mkdir -p "$CLEARLEDGER_RUN_DIR"
chmod 700 "$CLEARLEDGER_RUN_DIR"
exec 9>"$CLEARLEDGER_RUN_DIR/cd.lock"
flock -n 9 || { echo 'Local deployment already in progress' >&2; exit 1; }
# Only local compose/Terraform scripts, never staging or production.
cd "$root"
docker compose -f infra/floci/compose.yaml up -d --wait --wait-timeout 120
for attempt in $(seq 1 24); do
  if AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_DEFAULT_REGION=eu-west-3 AWS_EC2_METADATA_DISABLED=true aws --endpoint-url http://localhost:4566 sts get-caller-identity >/dev/null 2>&1; then break; fi
  sleep 5
done
bash infra/scripts/setup-state.sh
bash infra/ci/scripts/terraform-safe-apply.sh
bash infra/scripts/kubeconfig.sh
bash infra/scripts/configure-local.sh
# Transfer verified image manifests byte-for-byte; never build on the local runner.
bash infra/ci/scripts/promote-images.sh
# The script records a healthy rendered release for rollback and manages migrations.
bash infra/scripts/deploy.sh
