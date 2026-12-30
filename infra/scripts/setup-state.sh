#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
require_floci
bucket=clearledger-local-tfstate
if ! aws_local s3api head-bucket --bucket "$bucket" >/dev/null 2>&1; then
  aws_local s3api create-bucket --bucket "$bucket" --create-bucket-configuration LocationConstraint=eu-west-3 >/dev/null
fi
aws_local s3api put-bucket-versioning --bucket "$bucket" --versioning-configuration Status=Enabled
aws_local s3api put-public-access-block --bucket "$bucket" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
if [[ ${1:-} == --dynamodb ]]; then
  if ! aws_local dynamodb describe-table --table-name clearledger-local-tflock >/dev/null 2>&1; then
    aws_local dynamodb create-table --table-name clearledger-local-tflock --attribute-definitions AttributeName=LockID,AttributeType=S --key-schema AttributeName=LockID,KeyType=HASH --billing-mode PAY_PER_REQUEST >/dev/null
  fi
  aws_local dynamodb wait table-exists --table-name clearledger-local-tflock
  tf init -input=false -backend-config=backend-dynamodb.hcl
  exit
fi
[[ $# == 0 ]] || { echo 'Usage: setup-state.sh [--dynamodb]' >&2; exit 1; }
# Test S3's conditional-create semantics without touching the actual state or lock.
key="lock-probe/$(date +%s)-$$"
probe=$(mktemp)
trap 'rm -f "$probe"; aws_local s3api delete-object --bucket "$bucket" --key "$key" >/dev/null 2>&1 || true' EXIT
printf 'lock probe' > "$probe"
aws_local s3api put-object --bucket "$bucket" --key "$key" --body "$probe" --if-none-match '*' >/dev/null
if error=$(aws_local s3api put-object --bucket "$bucket" --key "$key" --body "$probe" --if-none-match '*' 2>&1); then
  echo 'Floci did not reject a duplicate conditional write; refusing to initialize unlocked state.' >&2
  exit 1
fi
if ! grep -qiE 'PreconditionFailed|412|ConditionalRequestConflict|409' <<< "$error"; then
  echo 'Could not verify S3 lock semantics. Check Floci/AWS CLI versions.' >&2
  exit 1
fi
printf 'State bucket created/verified: %s\n' "$bucket"
tf init -input=false -backend-config=backend.hcl
