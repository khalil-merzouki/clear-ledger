#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
source "$root/infra/scripts/common.sh"
require_floci
need skopeo
[[ "$SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]]
repositories=$(tf output -json repositories)
images='{}'
for target in server view demo migrations; do
  src=$(jq -er --arg t "$target" '.[$t]' <<< "$VERIFIED_REFS")
  [[ "$src" =~ ^ghcr\.io/khalil-merzouki/clear-ledger/$target@sha256:[a-f0-9]{64}$ ]]
  digest=${src##*@}
  hex=${digest#sha256:}
  tag="$SOURCE_SHA-${hex:0:16}"
  uri=$(jq -er --arg t "$target" '.[$t]' <<< "$repositories")
  [[ "$uri" =~ ^localhost:4566/[a-zA-Z0-9._/-]+$ || "$uri" =~ ^[0-9]{12}\.dkr\.ecr\.[a-z0-9-]+\.localhost:4566/[a-zA-Z0-9._/-]+$ ]]
  repo=${uri##*/}
  if existing=$(aws_local ecr describe-images --repository-name "$repo" --image-ids imageTag="$tag" --query 'imageDetails[0].imageDigest' --output text 2>/dev/null); then
    [[ "$existing" == "$digest" ]] || { echo 'Immutable local tag already points to a different digest' >&2; exit 1; }
  else
    skopeo copy --preserve-digests --dest-tls-verify=false --dest-creds "AWS:$(aws_local ecr get-login-password)" "docker://$src" "docker://$uri:$tag"
  fi
  actual=$(aws_local ecr describe-images --repository-name "$repo" --image-ids imageTag="$tag" --query 'imageDetails[0].imageDigest' --output text)
  [[ "$actual" == "$digest" ]] || { echo 'Local registry changed the image manifest digest' >&2; exit 1; }
  images=$(jq -c --arg t "$target" --arg ref "$uri@$digest" '. + {($t):$ref}' <<< "$images")
done
printf '%s\n' "$images" > "$RUN_DIR/images.json.tmp"
mv "$RUN_DIR/images.json.tmp" "$RUN_DIR/images.json"
