#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
require_floci
[[ ${1:-} == --confirm-local ]] || { echo 'Destructive operation: rerun with --confirm-local to delete ClearLedger local infrastructure and its data.' >&2; exit 1; }
# Do not operate against an ambient Kubernetes context, nor on any real AWS account.
if [[ -s "$KUBECONFIG" ]]; then require_local_kubeconfig; k delete namespace clearledger --ignore-not-found --timeout=120s || true; fi
tf destroy -input=false -auto-approve
rm -f "$KUBECONFIG" "$RUN_DIR/images.json"
echo 'Local resource state retained in the Floci S3 bucket. Stop Floci separately when finished.'
