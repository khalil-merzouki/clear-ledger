#!/usr/bin/env bash
set -euo pipefail
# CI images must already be loaded. Never rebuild them in this test.
root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"
export COMPOSE_PROJECT_NAME=clearledger-ci
export PROOF_AI_PROVIDER=simulator
unset OPENAI_API_KEY PLAID_CLIENT_ID PLAID_SANDBOX_SECRET DEMO_BRIDGE_SECRET DEMO_MERCHANTS
compose() { docker compose --env-file /dev/null -f compose.yaml -f infra/ci/compose.test.yaml "$@"; }
trap 'compose down -v --remove-orphans' EXIT
compose up -d --wait --no-build postgres redis
# Exercise the exact migration image against a real PostgreSQL server twice.
compose run --rm --no-deps migrations validate
compose run --rm --no-deps migrations up
compose run --rm --no-deps migrations up
compose up -d --wait --wait-timeout 180 --no-build server worker view demo
curl --fail --retry 5 --retry-connrefused http://127.0.0.1:8080/api/health
curl --fail --retry 5 --retry-connrefused http://127.0.0.1:4180/
compose exec -T server node dist/smoke-queue.js
