#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
require_floci
require_local_kubeconfig
need kubectl
[[ -s "$KUBECONFIG" && -s "$RUN_DIR/images.json" ]] || { echo 'Run kubeconfig and build-images first' >&2; exit 1; }
# Work on a private copy; never change tracked overlay files or store credentials in Git.
lock="$RUN_DIR/deploy.lock"
mkdir "$lock" || { echo 'Another deployment may be running. Do not remove the lock until verified.' >&2; exit 1; }
trap 'rmdir "$lock"' EXIT
generated=$(mktemp -d "$RUN_DIR/render.XXXXXX")
trap 'rm -rf "$generated"; rmdir "$lock"' EXIT
cp -R "$ROOT/infra/kubernetes/base" "$ROOT/infra/kubernetes/overlays" "$generated/"
mkdir -p "$generated/release" "$generated/migration-release"
image_entry() {
  local target=$1 ref
  ref=$(jq -er --arg key "$target" '.[$key]' "$RUN_DIR/images.json")
  [[ "$ref" =~ ^(localhost:4566/[^[:space:]]+|[0-9]{12}\.dkr\.ecr\.[a-z0-9-]+\.localhost:4566/[^[:space:]]+)@sha256:[a-f0-9]{64}$ ]] || { echo 'Refusing invalid or non-local image reference' >&2; return 1; }
  printf '  - name: clearledger-%s\n    newName: %s\n    digest: %s\n' "$target" "${ref%@*}" "${ref#*@}"
}
{
  printf 'apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources:\n  - ../base/migrations\nimages:\n'
  image_entry migrations
} > "$generated/migration-release/kustomization.yaml"
{
  printf 'apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources:\n  - ../overlays/local\nimages:\n'
  for target in server view demo; do image_entry "$target"; done
} > "$generated/release/kustomization.yaml"
k -n clearledger get secret clearledger-app clearledger-demo >/dev/null
# This job is intentionally outside the application kustomization: no rollout before successful migration.
k -n clearledger delete job clearledger-migrations --ignore-not-found --wait=true
k apply -k "$generated/migration-release"
if ! k -n clearledger wait --for=condition=complete job/clearledger-migrations --timeout=330s; then
  k -n clearledger logs job/clearledger-migrations || true
  exit 1
fi
k apply -k "$generated/release"
# Environment variables sourced from ConfigMaps and Secrets require a pod restart.
k -n clearledger rollout restart deployment/server deployment/worker deployment/demo
for service in server worker view demo proof-scanner mailpit; do
  k -n clearledger rollout status "deployment/$service" --timeout=600s
done
"$ROOT/infra/scripts/validate.sh"
