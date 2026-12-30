#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
require_floci
need kubectl; need terraform
cluster=$(tf output -raw cluster_name)
[[ "$cluster" == clearledger-local ]] || { echo 'Not the local cluster' >&2; exit 1; }
description=$(aws_local eks describe-cluster --name "$cluster" --output json)
endpoint=$(jq -er '.cluster.endpoint' <<< "$description")
[[ "$endpoint" =~ ^https://(localhost|127\.0\.0\.1):65[0-9][0-9]$ ]] || { echo "Unexpected local EKS endpoint: $endpoint" >&2; exit 1; }
expected_ca=$(jq -er '.cluster.certificateAuthority.data | select(length > 0)' <<< "$description")
port=${endpoint##*:}
network=clearledger-floci-network
# Floci can namespace container names by account, region and runtime. Its EKS API
# publishes the k3s API on a host port, so discover the container by that binding.
running=$(docker ps -q --filter "network=$network")
container=''
if [[ -n "$running" ]]; then
  ids=()
  while IFS= read -r id; do ids+=("$id"); done <<< "$running"
  container=$(docker inspect --type container "${ids[@]}" | jq -r --arg port "$port" --arg network "$network" -f "$ROOT/infra/scripts/k3s-container.jq")
fi
if [[ -z "$container" || "$container" == *$'\n'* ]]; then
  echo "Could not uniquely locate local k3s container publishing $port -> 6443/tcp on $network." >&2
  docker ps --filter "network=$network" --format 'table {{.Names}}\t{{.Image}}\t{{.Ports}}' >&2
  echo 'Check that the EKS cluster is ACTIVE and Floci is running in real mode.' >&2
  exit 1
fi
umask 077
tmp=$(mktemp "$RUN_DIR/kubeconfig.XXXXXX")
trap 'rm -f "$tmp"' EXIT
docker exec "$container" cat /etc/rancher/k3s/k3s.yaml > "$tmp"
name=$(kubectl --kubeconfig "$tmp" config view --minify -o jsonpath='{.clusters[0].name}')
actual_ca=$(kubectl --kubeconfig "$tmp" config view --raw --minify -o json | jq -er '.clusters[0].cluster["certificate-authority-data"] | select(length > 0)')
[[ "$actual_ca" == "$expected_ca" ]] || { echo 'The k3s certificate authority does not match the Floci EKS cluster; refusing to install kubeconfig.' >&2; exit 1; }
kubectl --kubeconfig "$tmp" config set-cluster "$name" --server="$endpoint" >/dev/null
kubectl --kubeconfig "$tmp" wait --for=condition=Ready node --all --timeout=180s
mv "$tmp" "$KUBECONFIG"
printf 'Local kubeconfig: %s\n' "$KUBECONFIG"
