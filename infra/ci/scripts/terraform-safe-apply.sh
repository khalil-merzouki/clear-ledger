#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
source "$root/infra/scripts/common.sh"
require_floci
need terraform
umask 077
plan=$(mktemp -d "$RUN_DIR/plan.XXXXXX")
trap 'rm -rf "$plan"' EXIT
# A saved plan is the only plan applied. Do not upload sensitive plan files or JSON.
tf plan -input=false -lock-timeout=120s -out="$plan/local.tfplan" > "$plan/plan.log"
tf show -json "$plan/local.tfplan" > "$plan/plan.json"
# Terraform omits resource_changes for some no-resource/no-op plans; normalize only an otherwise valid plan.
jq -e 'if (.format_version | type == "string") and (.errored != true) and ((.deferred_changes // []) | length == 0) then (if has("resource_changes") then . else . + {resource_changes: []} end) else error("Invalid or deferred plan") end' "$plan/plan.json" > "$plan/guard.json"
bash "$root/infra/ci/scripts/terraform-guard.sh" "$plan/guard.json"
tf apply -input=false -lock-timeout=120s "$plan/local.tfplan"
