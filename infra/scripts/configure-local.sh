#!/usr/bin/env bash
source "$(dirname "$0")/common.sh"
require_floci
require_local_kubeconfig
need helm; need kubectl; need openssl
[[ -s "$KUBECONFIG" ]] || { echo 'Run kubeconfig.sh first' >&2; exit 1; }
# The service proxies are inside Floci's Docker container; localhost inside pods is not the host.
ip=$(floci_ip)
[[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo 'Unable to resolve Floci container IP' >&2; exit 1; }
name=$(tf output -raw cluster_name)
[[ "$name" == clearledger-local ]] || exit 1
secret_name=$(tf output -raw secret_name)
[[ "$secret_name" == clearledger-local/app ]] || exit 1
bucket=$(tf output -raw proof_bucket)
db_port=$(aws_local rds describe-db-instances --db-instance-identifier "$name" --query 'DBInstances[0].Endpoint.Port' --output text)
redis_port=$(aws_local elasticache describe-replication-groups --replication-group-id "$name" --query 'ReplicationGroups[0].NodeGroups[0].PrimaryEndpoint.Port' --output text)
[[ "$db_port" =~ ^[0-9]+$ && "$redis_port" =~ ^[0-9]+$ ]] || { echo 'RDS/Redis proxy ports unavailable' >&2; exit 1; }
export LOCAL_DATABASE_URL="postgresql://clearledger:clearledger_local@$ip:$db_port/clearledger?sslmode=disable"
export LOCAL_AUTH_CODE_SECRET=$(openssl rand -hex 32)
# Preserve existing credentials on redeploy; explicit environment variables override opted-in integrations.
umask 077
secret_file=$(mktemp "$RUN_DIR/secret.XXXXXX")
trap 'rm -f "$secret_file"' EXIT
if ! current=$(aws_local secretsmanager get-secret-value --secret-id "$secret_name" --query SecretString --output text 2>&1); then
  if [[ "$current" == *ResourceNotFoundException* ]]; then current='{}'; else echo 'Unable to retrieve existing application secret' >&2; exit 1; fi
fi
case "$current" in None|null|'') current='{}';; esac
jq -e 'type == "object"' <<< "$current" >/dev/null
jq '{REDIS_PASSWORD:"", AUTH_CODE_SECRET:env.LOCAL_AUTH_CODE_SECRET, SMTP_URL:"smtp://mailpit:1025", OPENAI_API_KEY:"", PLAID_CLIENT_ID:"", PLAID_SANDBOX_SECRET:"", OPEN_BANKING_ENCRYPTION_KEY:"", PLAID_DEMO_BRIDGE_SECRET:"", DEMO_BRIDGE_SECRET:"", DEMO_MERCHANTS:"[]"} + . + {DATABASE_URL:env.LOCAL_DATABASE_URL} | reduce ["OPENAI_API_KEY","PLAID_CLIENT_ID","PLAID_SANDBOX_SECRET","OPEN_BANKING_ENCRYPTION_KEY","PLAID_DEMO_BRIDGE_SECRET","DEMO_BRIDGE_SECRET","DEMO_MERCHANTS"][] as $key (. ; if env[$key] != null then .[$key] = env[$key] else . end)' <<< "$current" > "$secret_file"
aws_local secretsmanager put-secret-value --secret-id "$secret_name" --secret-string "file://$secret_file" >/dev/null
k apply -f "$ROOT/infra/kubernetes/base/namespace.yaml"
k -n clearledger create configmap clearledger-config \
  --from-literal=HOST=0.0.0.0 --from-literal=APP_ORIGIN=http://localhost:8080 \
  --from-literal=DATABASE_MIGRATION_MODE=external --from-literal=DEPOSIT_SIMULATION=true \
  --from-literal=REDIS_HOST="$ip" --from-literal=REDIS_PORT="$redis_port" --from-literal=REDIS_TLS=false \
  --from-literal=PROOF_S3_BUCKET="$bucket" --from-literal=PROOF_S3_ENDPOINT="http://$ip:4566" \
  --from-literal=AWS_REGION=eu-west-3 --from-literal=AWS_ACCESS_KEY_ID=test --from-literal=AWS_SECRET_ACCESS_KEY=test \
  --from-literal=AWS_EC2_METADATA_DISABLED=true --from-literal=PROOF_SCANNER_HOST=proof-scanner \
  --from-literal=PROOF_AI_PROVIDER="${PROOF_AI_PROVIDER:-simulator}" \
  --dry-run=client -o yaml | k apply -f -
# Local-only dummy emulator credentials, never real AWS credentials.
mkdir -p "$RUN_DIR/helm-cache/repository"
HELM_CACHE_HOME="$RUN_DIR/helm-cache" HELM_REPOSITORY_CACHE="$RUN_DIR/helm-cache/repository" \
  helm --kubeconfig "$KUBECONFIG" upgrade --install external-secrets external-secrets --repo https://charts.external-secrets.io \
  --version 2.8.0 --namespace external-secrets --create-namespace --set installCRDs=true --wait --timeout 5m
k -n external-secrets set env deployment/external-secrets AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test \
  AWS_REGION=eu-west-3 AWS_SECRETSMANAGER_ENDPOINT="http://$ip:4566" AWS_STS_ENDPOINT="http://$ip:4566" AWS_EC2_METADATA_DISABLED=true
k -n external-secrets rollout status deployment/external-secrets --timeout=180s
k apply -f "$ROOT/infra/kubernetes/secrets/base/store.yaml"
k apply -f "$ROOT/infra/kubernetes/secrets/base/app.yaml" -f "$ROOT/infra/kubernetes/secrets/base/demo.yaml"
# Request fresh sync even when the resource already exists.
k -n clearledger annotate externalsecret clearledger-app clearledger-demo force-sync="$(date +%s)" --overwrite
k -n clearledger wait --for=condition=Ready externalsecret/clearledger-app externalsecret/clearledger-demo --timeout=180s

# Ready may describe an earlier reconciliation; confirm the values synchronized
# without printing any credential or waiting on the operator's next interval.
for attempt in $(seq 1 36); do
  if k -n clearledger get secret clearledger-app clearledger-demo -o json | jq -e --slurpfile expected "$secret_file" '[.items[].data | to_entries[] | {key, value: (.value | @base64d)}] | from_entries as $actual | ($actual | length) == 11 and all($actual | to_entries[]; .value == $expected[0][.key])' >/dev/null; then
    echo 'Secrets synchronization verified'; exit 0
  fi
  sleep 5
done
echo 'Secrets did not synchronize to the expected version' >&2
exit 1
