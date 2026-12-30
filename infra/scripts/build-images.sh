#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
require_floci
need terraform; need git
cd "$ROOT"
sha=$(git rev-parse HEAD)
tag="$sha"
if [[ -n $(git status --porcelain) ]]; then
  [[ ${ALLOW_DIRTY:-0} == 1 ]] || { echo 'Commit changes first, or set ALLOW_DIRTY=1 for a local development build.' >&2; exit 1; }
  [[ -z ${RELEASE_VERSION:-} ]] || { echo 'Release tags require a clean checkout.' >&2; exit 1; }
  tag="dev-${sha:0:12}-$(date +%s)-$$"
fi
if [[ -n ${RELEASE_VERSION:-} && ! $RELEASE_VERSION =~ ^v?[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]]; then
  echo 'RELEASE_VERSION must be a semantic version.' >&2; exit 1
fi
repositories=$(tf output -json repositories)
images='{}'
for target in server view demo migrations; do
  uri=$(jq -er --arg t "$target" '.[$t]' <<< "$repositories")
  # Reject registry URLs that could refer to real AWS or a non-local service.
  [[ "$uri" =~ ^(localhost|127\.0\.0\.1):4566/[^[:space:]]+$ || "$uri" =~ ^[0-9]{12}\.dkr\.ecr\.[a-z0-9-]+\.localhost:4566/[^[:space:]]+$ ]] || { echo "Unexpected local registry: $uri" >&2; exit 1; }
  repo=${uri##*/}
  registry=${uri%%/*}
  aws_local ecr get-login-password | docker login --username AWS --password-stdin "$registry" >/dev/null
  if ! digest=$(aws_local ecr describe-images --repository-name "$repo" --image-ids imageTag="$tag" --query 'imageDetails[0].imageDigest' --output text 2>/dev/null); then
    docker build --target "$target" --tag "$uri:$tag" "$ROOT"
    docker push "$uri:$tag"
    digest=$(aws_local ecr describe-images --repository-name "$repo" --image-ids imageTag="$tag" --query 'imageDetails[0].imageDigest' --output text)
  fi
  [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]] || { echo 'Could not resolve immutable digest' >&2; exit 1; }
  if [[ -n ${RELEASE_VERSION:-} ]]; then
    if existing=$(aws_local ecr describe-images --repository-name "$repo" --image-ids imageTag="$RELEASE_VERSION" --query 'imageDetails[0].imageDigest' --output text 2>/dev/null); then
      [[ "$existing" == "$digest" ]] || { echo 'Release tag already points to another digest' >&2; exit 1; }
    else
      docker pull "$uri@$digest"
      docker tag "$uri@$digest" "$uri:$RELEASE_VERSION"
      docker push "$uri:$RELEASE_VERSION"
    fi
  fi
  images=$(jq --arg t "$target" --arg ref "$uri@$digest" '. + {($t):$ref}' <<< "$images")
done
printf '%s\n' "$images" > "$RUN_DIR/images.json.tmp"
mv "$RUN_DIR/images.json.tmp" "$RUN_DIR/images.json"
echo "Image references saved to $RUN_DIR/images.json"
