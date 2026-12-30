#!/usr/bin/env bash
set -euo pipefail
[[ "$SOURCE_SHA" =~ ^[0-9a-f]{40}$ && "$SOURCE_RUN" =~ ^[0-9]+$ && "$SOURCE_ATTEMPT" =~ ^[0-9]+$ ]]
# Dispatch is the final public job: allow it to finish before accepting its release.
for attempt in $(seq 1 30); do
  run=$(gh api "repos/$SOURCE_REPO/actions/runs/$SOURCE_RUN")
  jq -e --arg sha "$SOURCE_SHA" --arg attempt "$SOURCE_ATTEMPT" '.head_sha == $sha and .event == "push" and .head_branch == "local-dev" and .path == ".github/workflows/local-cd.yml" and (.run_attempt | tostring) == $attempt' <<< "$run" >/dev/null
  if [[ $(jq -r '.status' <<< "$run") == completed ]]; then break; fi
  sleep 5
done
jq -e '.status == "completed" and .conclusion == "success"' <<< "$run" >/dev/null
# A queued stale release is not allowed to overwrite a newer commit.
[[ $(gh api "repos/$SOURCE_REPO/git/ref/heads/local-dev" --jq '.object.sha') == "$SOURCE_SHA" ]]
gh api --method POST "repos/$SOURCE_REPO/statuses/$SOURCE_SHA" -f state=pending -f context=local/deployment -f description='Local deployment preflight' >/dev/null
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
refs='{}'
for target in server view demo migrations; do
  gh run download "$SOURCE_RUN" -R "$SOURCE_REPO" -n "ref-$target" -D "$work/$target"
  ref=$(cat "$work/$target/$target.txt")
  prefix="ghcr.io/${SOURCE_REPO,,}/$target@"
  [[ "$ref" == "$prefix"* && "${ref#"$prefix"}" =~ ^sha256:[0-9a-f]{64}$ ]]
  # Public packages can be read anonymously; login with a read-only token for GH CLI OCI verification.
  gh attestation verify "oci://$ref" --repo "$SOURCE_REPO" \
    --signer-workflow "$SOURCE_REPO/.github/workflows/local-cd.yml" --source-ref refs/heads/local-dev \
    --source-digest "$SOURCE_SHA" --deny-self-hosted-runners >/dev/null
  refs=$(jq -c --arg target "$target" --arg ref "$ref" '. + {($target):$ref}' <<< "$refs")
done
printf 'refs=%s\nsha=%s\n' "$refs" "$SOURCE_SHA" >> "$GITHUB_OUTPUT"
