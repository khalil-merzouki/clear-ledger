#!/usr/bin/env bash
set -euo pipefail
# Accept a saved plan's JSON only. Missing, invalid or unknown operations fail closed.
jq -e '
  type == "object" and (.errored != true) and
  (.resource_changes | type == "array") and
  all(.resource_changes[]; (.change.actions | type == "array") and
    (.change.actions | length > 0) and all(.change.actions[]; . == "no-op" or . == "read" or . == "create" or . == "update"))
' "$1" >/dev/null || { echo 'Blocked Terraform plan: destructive, replacement or unknown action.' >&2; exit 1; }
