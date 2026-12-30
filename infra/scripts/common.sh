#!/usr/bin/env bash
# Shared safety boundary: these scripts are intentionally Floci-only.
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
TF_DIR="$ROOT/infra/terraform/environments/local"
COMPOSE="$ROOT/infra/floci/compose.yaml"
RUN_DIR=${CLEARLEDGER_RUN_DIR:-"$ROOT/run/floci"}
[[ "$RUN_DIR" == /* ]] || { echo 'Local run directory must be absolute.' >&2; exit 1; }
mkdir -p "$RUN_DIR"
chmod 700 "$RUN_DIR"
export KUBECONFIG="$RUN_DIR/kubeconfig"
unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_SESSION_TOKEN AWS_SECURITY_TOKEN AWS_WEB_IDENTITY_TOKEN_FILE AWS_ROLE_ARN AWS_ROLE_SESSION_NAME
export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test AWS_DEFAULT_REGION=eu-west-3 AWS_REGION=eu-west-3
export AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_EC2_METADATA_DISABLED=true AWS_ENDPOINT_URL=http://localhost:4566 AWS_PAGER=''
export TF_VAR_account_id=000000000000 TF_VAR_region=eu-west-3
aws_local() { aws --endpoint-url http://localhost:4566 --region eu-west-3 "$@"; }
tf() { terraform -chdir="$TF_DIR" "$@"; }
k() { kubectl --kubeconfig "$KUBECONFIG" "$@"; }
need() { command -v "$1" >/dev/null || { echo "Missing required tool: $1" >&2; exit 1; }; }
require_floci() {
  need docker; need aws; need jq
  local id
  id=$(docker compose -f "$COMPOSE" ps -q floci)
  [[ -n "$id" && $(docker inspect -f '{{.State.Running}}' "$id") == true ]] || { echo 'Start the repository Floci Compose service first.' >&2; exit 1; }
  aws_local sts get-caller-identity >/dev/null
}
floci_ip() {
  docker inspect -f '{{(index .NetworkSettings.Networks "clearledger-floci-network").IPAddress}}' "$(docker compose -f "$COMPOSE" ps -q floci)"
}

require_local_kubeconfig() {
  [[ -s "$KUBECONFIG" ]] || { echo 'Run kubeconfig.sh first' >&2; exit 1; }
  local actual expected
  actual=$(k config view --minify -o jsonpath='{.clusters[0].cluster.server}')
  expected=$(aws_local eks describe-cluster --name clearledger-local --query 'cluster.endpoint' --output text)
  [[ "$expected" =~ ^https://(localhost|127\.0\.0\.1):65[0-9][0-9]$ && "$actual" == "$expected" ]] || { echo 'Refusing to use a kubeconfig that is not the local Floci cluster.' >&2; exit 1; }
}
