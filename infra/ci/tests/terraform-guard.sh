#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
file=$(mktemp)
trap 'rm -f "$file"' EXIT
guard() { bash "$root/infra/ci/scripts/terraform-guard.sh" "$file"; }
for actions in '["create"]' '["update"]' '["no-op"]' '["read"]'; do
  printf '{"resource_changes":[{"change":{"actions":%s}}]}\n' "$actions" > "$file"
  guard
done
for actions in '["delete"]' '["delete","create"]' '["create","delete"]' '["forget"]' '[]' 'null'; do
  printf '{"resource_changes":[{"change":{"actions":%s}}]}\n' "$actions" > "$file"
  if guard; then echo "Unsafe actions accepted: $actions" >&2; exit 1; fi
done
printf '{"resource_changes":[]}\n' > "$file"; guard
printf '{}\n' > "$file"; if guard; then exit 1; fi
printf 'invalid JSON\n' > "$file"; if guard; then exit 1; fi
echo 'Terraform guard tests passed'
