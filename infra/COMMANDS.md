# Infrastructure command reference

Run commands from the **repository root** unless marked otherwise. Use a Bash shell (`bash` from macOS zsh). Commands are manual so you can inspect each stage before proceeding. Install AWS CLI v2, Terraform >= 1.11, kubectl, Helm, Kustomize, jq, Docker/buildx and (for local Kubernetes) k3d. Use a dedicated sandbox AWS account, synthetic data and a clean Git checkout for cloud builds.

## 1. Verify and authenticate

```bash
aws configure sso --profile clearledger-sandbox
aws sso login --profile clearledger-sandbox
export AWS_PROFILE=clearledger-sandbox AWS_REGION=eu-west-3
aws sts get-caller-identity
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
# Double-check the account before proceeding.
```

Do not use the root account, production credentials or Floci endpoint overrides. Unset AWS_ENDPOINT_URL and service-specific overrides first if present.

## 2. One-time state and budget bootstrap

These resources deliberately live outside the disposable Terraform root. The following example is for Paris; in us-east-1 omit the location-constraint option. Choose a globally unique bucket and keep its name for future sessions.

```bash
STATE_BUCKET="clearledger-state-${ACCOUNT}-${AWS_REGION}"
aws s3api create-bucket --bucket "$STATE_BUCKET" --region "$AWS_REGION" \
  --create-bucket-configuration LocationConstraint="$AWS_REGION"
aws s3api put-public-access-block --bucket "$STATE_BUCKET" \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-versioning --bucket "$STATE_BUCKET" \
  --versioning-configuration Status=Enabled
aws s3api put-bucket-encryption --bucket "$STATE_BUCKET" \
  --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
aws s3api get-bucket-versioning --bucket "$STATE_BUCKET"
```

Set a recurring **$25 actual-cost budget** with 50%, 80% and 100% email alerts in the [AWS Budgets console](https://console.aws.amazon.com/billing/home#/budgets). Create it once before applying. This account-wide safety net is not a hard limit and notifications may lag usage. State access should be limited to the sandbox infrastructure operator; the backend uses S3 lockfiles, no DynamoDB.

## 3. Validate and provision

```bash
terraform fmt -check -recursive infra/terraform
terraform -chdir=infra/terraform init -backend=false
terraform -chdir=infra/terraform validate
for dir in base/dependencies base/migrations overlays/local overlays/aws overlays/aws/dependencies secrets/base; do
  kubectl kustomize "infra/kubernetes/$dir" >/dev/null || exit 1
done
pnpm lint
pnpm test
```

After successful local validation, configure the real backend and review an AWS plan. Replace the example account and /32 with your current public IPv4 address. The region must match the backend. Do not upload the real tfvars or backend file.

```bash
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars
cp backend.hcl.example backend.local.hcl
# Edit terraform.tfvars and backend.local.hcl (bucket = the state bucket above).
terraform init -reconfigure -backend-config=backend.local.hcl
terraform plan -out=sandbox.tfplan
terraform show sandbox.tfplan
# Only after reviewing charges, account and plan:
terraform apply sandbox.tfplan
terraform output
cd ../..
```

Allow time for EKS and the CloudFront VPC origin/distributions. Use SSO login again if credentials expire. Verify the EKS version is under standard support. On subsequent sessions reuse the same backend; don't change its key while resources exist.

## 4. Docker images: build and push

Use a committed checkout and the image tag from that commit. ECR tags are immutable. If the tag exists, reuse it rather than overwriting it. The AWS node is x86-64 (Mac ARM builds use buildx). Check both registry and identity before pushing.

```bash
TAG=$(git rev-parse HEAD)
test -z "$(git status --porcelain)" || { echo "Commit changes first"; exit 1; }
REPOS=$(terraform -chdir=infra/terraform output -json repositories)
REGISTRY=$(jq -r '.server | split("/")[0]' <<< "$REPOS")
aws ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY"
for target in server view demo migrations; do
  URI=$(jq -r --arg target "$target" '.[$target]' <<< "$REPOS")
  docker buildx build --platform linux/amd64 --target "$target" --tag "$URI:$TAG" --push . || exit 1
done
```

Stop on any build failure and fix it before deployment. Review ECR scan results. For repeat deployment verify all four image tags using `aws ecr describe-images --repository-name clearledger-sandbox-server --image-ids imageTag="$TAG"` (repeat per target).

## 5. Cluster and controllers

```bash
CLUSTER=$(terraform -chdir=infra/terraform output -raw cluster_name)
aws eks update-kubeconfig --name "$CLUSTER" --region "$AWS_REGION" --alias clearledger-sandbox
kubectl config current-context
kubectl --context clearledger-sandbox get nodes
kubectl --context clearledger-sandbox get pods -A
helm repo add external-secrets https://charts.external-secrets.io
helm repo add eks https://aws.github.io/eks-charts
helm repo update
# Confirm chart versions are available before installing:
helm search repo external-secrets/external-secrets --versions | head
helm search repo eks/aws-load-balancer-controller --versions | head
VPC=$(terraform -chdir=infra/terraform output -raw vpc_id)
helm upgrade --install external-secrets external-secrets/external-secrets \
  --version 2.8.0 --kube-context clearledger-sandbox --namespace external-secrets \
  --create-namespace --set installCRDs=true --set serviceAccount.name=external-secrets --wait --timeout 5m
helm upgrade --install aws-load-balancer-controller eks/aws-load-balancer-controller \
  --version 3.6.3 --kube-context clearledger-sandbox --namespace kube-system \
  --set clusterName="$CLUSTER" --set region="$AWS_REGION" --set vpcId="$VPC" \
  --set serviceAccount.name=aws-load-balancer-controller \
  --set enableServiceMutatorWebhook=false --wait --timeout 5m
kubectl --context clearledger-sandbox get crd targetgroupbindings.elbv2.k8s.aws externalsecrets.external-secrets.io
kubectl --context clearledger-sandbox apply -f infra/kubernetes/base/namespace.yaml
```

The EBS CSI driver and Pod Identity Agent are EKS add-ons. The ALB controller only manages target registrations; do not create an Ingress or LoadBalancer service in this sandbox. Check the service-account names match Terraform. ESO uses its runtime Pod Identity, not credentials supplied in a manifest.

## 6. Populate secrets (never commit these)

Use `umask 077` and an ignored directory. Copy the three example JSON documents and edit them locally using a trusted editor. Generate independent random passwords with `openssl rand -hex 32`. The app database URL must contain the same PostgreSQL password as dependencies; the Redis and SeaweedFS credentials must match in both files. Use URL-safe random hex for the database password. Set actual sandbox Plaid credentials and live OpenAI credentials only when appropriate; configure the associated model names in section 7. Do not use any real banking data. Demo bridge secrets must match on the two applications if enabled.

```bash
umask 077
mkdir -p run/sandbox-secrets
for name in app demo dependencies; do
  cp "infra/kubernetes/secrets/examples/$name.json.example" "run/sandbox-secrets/$name.json"
done
# Edit every REPLACE_* value; never echo secret contents.
# JSON values must all be strings. Optional integrations can be empty until configured.
for name in app demo dependencies; do
  jq -e 'type == "object" and all(.[]; type == "string" and (startswith("REPLACE_") | not))' \
    "run/sandbox-secrets/$name.json" >/dev/null || { echo "Invalid $name"; exit 1; }
  aws secretsmanager put-secret-value --secret-id "clearledger-sandbox/$name" \
    --secret-string "file://run/sandbox-secrets/$name.json" >/dev/null || exit 1
done
# Region is the Terraform region; store template defaults to Paris.
sed "s/region: eu-west-3/region: $AWS_REGION/" infra/kubernetes/secrets/base/store.yaml | \
  kubectl --context clearledger-sandbox apply -f -
kubectl --context clearledger-sandbox apply -f infra/kubernetes/secrets/base/app.yaml \
  -f infra/kubernetes/secrets/base/demo.yaml -f infra/kubernetes/secrets/base/dependencies.yaml
kubectl --context clearledger-sandbox -n clearledger wait --for=condition=Ready \
  externalsecret/clearledger-app externalsecret/clearledger-demo externalsecret/clearledger-dependencies --timeout=180s
```

Run `kubectl --context clearledger-sandbox -n clearledger describe externalsecret clearledger-app` if synchronization fails (avoid dumping Secret objects). Delete local secret files when no longer needed; retain any external service credentials only in your authorized password manager. Rotate credentials if exposed. Terraform never receives the JSON values.

## 7. Configuration, dependencies, migrations, deployment

Retrieve the generated endpoints. Configure live integrations using the existing application controls; for example `gpt-4o-mini` for proofs and reconciliation. Use synthetic data, independent provider budgets and a separate test key.

```bash
ENDPOINTS=$(terraform -chdir=infra/terraform output -json endpoints)
VIEW_URL=$(jq -r .view <<< "$ENDPOINTS")
DEMO_URL=$(jq -r .demo <<< "$ENDPOINTS")
kubectl --context clearledger-sandbox -n clearledger create configmap clearledger-config \
  --from-literal=HOST=0.0.0.0 --from-literal=NODE_ENV=production \
  --from-literal=APP_ORIGIN="$VIEW_URL" --from-literal=DEMO_PUBLIC_HOST="${DEMO_URL#https://}" \
  --from-literal=DATABASE_MIGRATION_MODE=external --from-literal=DEPOSIT_SIMULATION=false \
  --from-literal=REDIS_HOST=redis --from-literal=REDIS_PORT=6379 --from-literal=REDIS_TLS=false \
  --from-literal=AWS_REGION="$AWS_REGION" --from-literal=AWS_EC2_METADATA_DISABLED=true \
  --from-literal=PROOF_S3_ENDPOINT=http://proof-storage:8333 --from-literal=PROOF_S3_BUCKET=clearledger-proofs \
  --from-literal=PROOF_SCANNER_HOST=proof-scanner --from-literal=PROOF_AI_PROVIDER=openai \
  --from-literal=OPENAI_PROOF_MODEL=gpt-4o-mini --from-literal=OPENAI_RECONCILIATION_MODEL=gpt-4o-mini \
  --dry-run=client -o yaml | kubectl --context clearledger-sandbox apply -f -

kubectl --context clearledger-sandbox apply -k infra/kubernetes/overlays/aws/dependencies
for service in postgres redis proof-storage mailpit; do
  kubectl --context clearledger-sandbox -n clearledger rollout status deployment/"$service" --timeout=300s || exit 1
done
kubectl --context clearledger-sandbox -n clearledger get pvc
# Work on an ignored copy; do not mutate the checked-in image placeholders.
mkdir -p run
cp -R infra/kubernetes run/aws-kubernetes
cd run/aws-kubernetes/base/migrations
kustomize edit set image clearledger-migrations="$(jq -r .migrations <<< "$REPOS"):$TAG"
cd ../../../..
# For a retry of an already completed or failed migration Job, delete that Job first.
kubectl --context clearledger-sandbox apply -k run/aws-kubernetes/base/migrations
kubectl --context clearledger-sandbox -n clearledger wait --for=condition=complete job/clearledger-migrations --timeout=330s
kubectl --context clearledger-sandbox -n clearledger logs job/clearledger-migrations
```

**Stop if the migration fails**; investigate before continuing. On retry delete the failed Job, not the database. Start the app only after successful migrations.

```bash
cd run/aws-kubernetes/overlays/aws
for target in server view demo; do
  kustomize edit set image "clearledger-$target=$(jq -r --arg t "$target" '.[$t]' <<< "$REPOS"):$TAG" || exit 1
done
cd ../../../..
kubectl --context clearledger-sandbox apply -k run/aws-kubernetes/overlays/aws
for app in server worker view demo proof-scanner; do
  kubectl --context clearledger-sandbox -n clearledger rollout status deployment/"$app" --timeout=600s || exit 1
done
kubectl --context clearledger-sandbox -n clearledger get targetgroupbindings
curl -fsS "$VIEW_URL/api/health"
printf 'Admin: %s\nDemo: %s\n' "$VIEW_URL" "$DEMO_URL"
```

Remove or rename the generated copy before rebuilding it on subsequent releases. For initial demo admin provisioning, use the existing command: `kubectl --context clearledger-sandbox -n clearledger exec deployment/server -- pnpm provision:demo`. View test email via the internal Mailpit UI using port-forward below; never publish Mailpit. Check the target group health and application endpoints before sending a URL to anyone.

## 8. Operational commands

```bash
kubectl --context clearledger-sandbox -n clearledger get pods,svc,pvc
kubectl --context clearledger-sandbox -n clearledger get events --sort-by=.lastTimestamp
kubectl --context clearledger-sandbox -n clearledger logs deployment/server --tail=100
kubectl --context clearledger-sandbox -n clearledger logs deployment/worker --tail=100
kubectl --context clearledger-sandbox -n clearledger describe pod POD_NAME
kubectl --context clearledger-sandbox -n clearledger port-forward svc/mailpit 8025:8025
# Open http://localhost:8025 while the foreground command runs (Ctrl-C to stop).
aws elbv2 describe-target-health --target-group-arn "$(terraform -chdir=infra/terraform output -json target_group_arns | jq -r .view)"
```

## 9. Destroy and verify (irreversible sandbox data deletion)

Verify the account and context. Remove target bindings and application data **before** terminating EKS/controllers. No real data may be in this namespace. Review the namespace resources and PVCs first.

```bash
aws sts get-caller-identity
kubectl --context clearledger-sandbox -n clearledger get all,pvc,targetgroupbindings
kubectl --context clearledger-sandbox -n clearledger delete targetgroupbindings view demo --ignore-not-found
kubectl --context clearledger-sandbox delete namespace clearledger --wait=true --timeout=600s
kubectl --context clearledger-sandbox get pv
# Confirm the three sandbox PVC volumes are gone; do not delete arbitrary account volumes.
terraform -chdir=infra/terraform plan -destroy -out=destroy.tfplan
terraform -chdir=infra/terraform show destroy.tfplan
# Only after checking the exact resources that will be destroyed:
terraform -chdir=infra/terraform apply destroy.tfplan
terraform -chdir=infra/terraform state list
```

ALB and CloudFront are Terraform-owned; wait for CloudFront deletion and its VPC origin network interfaces to disappear. If interrupted, rerun the destroy plan using the same state and credentials. If volumes, ENIs or controller resources remain, investigate the exact tags/IDs before deleting.

```bash
aws eks list-clusters
aws ec2 describe-instances --filters Name=tag:Project,Values=clearledger Name=instance-state-name,Values=pending,running,stopping,stopped --query 'Reservations[].Instances[].InstanceId'
aws ec2 describe-nat-gateways --filter Name=tag:Project,Values=clearledger --query 'NatGateways[?State!=`deleted`].NatGatewayId'
aws ec2 describe-volumes --filters Name=tag:CSIVolumeName,Values=pvc-* --query 'Volumes[].{Id:VolumeId,State:State,Tags:Tags}'
aws ec2 describe-addresses --filters Name=tag:Project,Values=clearledger
aws elbv2 describe-load-balancers --names clearledger-sandbox
aws ecr describe-repositories --query 'repositories[?starts_with(repositoryName, `clearledger-sandbox-`)].repositoryName'
aws cloudfront list-distributions --query 'DistributionList.Items[?starts_with(Comment, `clearledger-sandbox-`)].{Id:Id,Enabled:Enabled}'
aws cloudfront list-vpc-origins
aws secretsmanager list-secrets --query 'SecretList[?starts_with(Name, `clearledger-sandbox/`)].Name'
```

The ALB query should report not found. Some deletions are asynchronous. Inspect AWS Billing again after usage has posted. Keep the S3 state bucket and budget; old versioned state consumes small storage. Never delete state to make Terraform report an empty list. Application data and images are intentionally lost after destruction.

## 10. Daily local development and optional Kubernetes test

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f server
# Browser: http://localhost:8080, demo http://localhost:4180, Mailpit http://localhost:8025.
docker compose down
```

For k3d, use a dedicated cluster and never your AWS context. The same image targets use the native local platform.

```bash
k3d cluster create clearledger-local --servers 1 --agents 0
kubectl --context k3d-clearledger-local apply -f infra/kubernetes/base/namespace.yaml
TAG=$(git rev-parse --short HEAD)
for target in server view demo migrations; do
  docker build --target "$target" -t "clearledger-$target:$TAG" . || exit 1
  k3d image import "clearledger-$target:$TAG" -c clearledger-local || exit 1
done
docker exec k3d-clearledger-local-server-0 crictl images | grep clearledger
```

Verify all four tags are present on the k3d node before applying any workloads. If a Job reports `ImagePullBackOff` or `DeadlineExceeded`, inspect its events, import the missing image and delete/recreate only the failed Job; do not delete the database or PVCs.

For local k3d, use three private environment files in the ignored directory `run/local-secrets`. The AWS path in section 6 continues to use JSON and AWS Secrets Manager. Kubernetes does not inherit your shell environment automatically.

For a **new** local sandbox, copy the templates once (do not overwrite existing credentials):

```bash
umask 077
mkdir -p run/local-secrets
for name in app demo dependencies; do
  if [ ! -e "run/local-secrets/$name.env" ]; then
    cp "infra/kubernetes/secrets/examples/$name.env.example" "run/local-secrets/$name.env"
  fi
  chmod 600 "run/local-secrets/$name.env"
done
```

Open the three private files in your editor and replace the placeholders:

- `dependencies.env`: PostgreSQL, Redis and SeaweedFS passwords/keys.
- `app.env`: the matching password in `DATABASE_URL`, Redis and SeaweedFS credentials, auth secret and optional integrations.
- `demo.env`: optional demo merchant profiles and bridge secret.

Generate independent random values with `openssl rand -hex 32`; keep the database password URL-safe and identical to the password used by PostgreSQL. Reuse an existing encryption key and passwords for persistent data. For kubectl env files use literal `KEY=value` lines, without shell `export` statements, variable substitutions or enclosing quotes. Keep JSON values such as `DEMO_MERCHANTS` on a single line. Do not source these files into your shell.

If you already have local JSON secret files from an earlier revision, convert them once without regenerating credentials or overwriting existing env files:

```bash
(
  set -e
  umask 077
  for name in app demo dependencies; do
    if [ -e "run/local-secrets/$name.env" ]; then
      echo "$name.env already exists; skipping"
      continue
    fi
    jq -e 'type == "object" and all(.[]; type == "string" and (test("[\r\n]") | not))' \
      "run/local-secrets/$name.json" >/dev/null
    jq -r 'to_entries[] | "\(.key)=\(.value)"' "run/local-secrets/$name.json" \
      > "run/local-secrets/$name.env"
    chmod 600 "run/local-secrets/$name.env"
  done
)
```

Keep the old JSON files until you have verified the env files and working deployment. Remove redundant local copies afterwards if no longer needed. Do not use any of these files for AWS.

Create or update the three Secrets using the env files. The generated manifest is piped directly to Kubernetes, not printed or saved. Confirm that there are no remaining `REPLACE_` placeholders before applying.

```bash
(
  set -e
  set -o pipefail
  for name in app demo dependencies; do
    if grep -q '=REPLACE_' "run/local-secrets/$name.env"; then
      echo "Replace the placeholders in $name.env first"
      exit 1
    fi
    kubectl --context k3d-clearledger-local -n clearledger create secret generic "clearledger-$name" \
      --from-env-file="run/local-secrets/$name.env" --dry-run=client -o yaml | \
      kubectl --context k3d-clearledger-local apply -f -
  done
)
```

Create the non-secret ConfigMap and deploy the dependencies:

```bash
kubectl --context k3d-clearledger-local -n clearledger create configmap clearledger-config \
  --from-literal=HOST=0.0.0.0 --from-literal=APP_ORIGIN=http://localhost:8080 \
  --from-literal=DATABASE_MIGRATION_MODE=external --from-literal=DEPOSIT_SIMULATION=true \
  --from-literal=REDIS_HOST=redis --from-literal=REDIS_PORT=6379 --from-literal=REDIS_TLS=false \
  --from-literal=AWS_REGION=eu-west-3 --from-literal=AWS_EC2_METADATA_DISABLED=true \
  --from-literal=PROOF_S3_ENDPOINT=http://proof-storage:8333 --from-literal=PROOF_S3_BUCKET=clearledger-proofs \
  --from-literal=PROOF_SCANNER_HOST=proof-scanner --from-literal=PROOF_AI_PROVIDER=simulator \
  --dry-run=client -o yaml | kubectl --context k3d-clearledger-local apply -f -
kubectl --context k3d-clearledger-local apply -k infra/kubernetes/base/dependencies
for service in postgres redis proof-storage mailpit; do
  kubectl --context k3d-clearledger-local -n clearledger rollout status deployment/"$service" --timeout=300s || exit 1
done
cp -R infra/kubernetes run/local-kubernetes
cd run/local-kubernetes/base/migrations
kustomize edit set image clearledger-migrations="clearledger-migrations:$TAG"
cd ../../../..
kubectl --context k3d-clearledger-local apply -k run/local-kubernetes/base/migrations
kubectl --context k3d-clearledger-local -n clearledger wait --for=condition=complete job/clearledger-migrations --timeout=330s
```

Only after migrations succeed:

```bash
cd run/local-kubernetes/overlays/local
for target in server view demo; do kustomize edit set image "clearledger-$target=clearledger-$target:$TAG" || exit 1; done
cd ../../../..
kubectl --context k3d-clearledger-local apply -k run/local-kubernetes/overlays/local
kubectl --context k3d-clearledger-local -n clearledger rollout status deployment/server --timeout=600s
kubectl --context k3d-clearledger-local -n clearledger port-forward svc/view 8080:80
# Separate terminals, same context:
kubectl --context k3d-clearledger-local -n clearledger port-forward svc/demo 4180:4180
kubectl --context k3d-clearledger-local -n clearledger port-forward svc/mailpit 8025:8025
```

In separate terminals, check the API and test the frontend:

```bash
curl -fsS http://localhost:8080/api/health
kubectl --context k3d-clearledger-local -n clearledger get pods,pvc,jobs
```

### Configure the merchant demo locally

For a fresh database, provision the example administrator:

```bash
kubectl --context k3d-clearledger-local -n clearledger exec deployment/server -- pnpm provision:demo
```

Open Mailpit at http://localhost:8025 and follow the activation email for `admin@northstar.example`. Sign in at http://localhost:8080. Under **Merchant settings**, create a merchant API key with Create deposits and Read deposits permissions. Only use a test merchant and synthetic receiving accounts.

Edit `run/local-secrets/demo.env` in your local editor. Set the merchant profile to the test key just created (the value is a single line of JSON, with no enclosing quotes):

```dotenv
DEMO_MERCHANTS=[{"id":"northstar","name":"Northstar Commerce","apiKey":"REPLACE_WITH_MERCHANT_API_KEY"}]
```

Apply the updated demo Secret and restart only the demo deployment:

```bash
kubectl --context k3d-clearledger-local -n clearledger create secret generic clearledger-demo \
  --from-env-file=run/local-secrets/demo.env --dry-run=client -o yaml | \
  kubectl --context k3d-clearledger-local apply -f -
kubectl --context k3d-clearledger-local -n clearledger rollout restart deployment/demo
kubectl --context k3d-clearledger-local -n clearledger rollout status deployment/demo --timeout=300s
```

Open http://localhost:4180 to test the merchant. For the AWS demo, use a separate sandbox merchant key in the AWS Secrets Manager demo secret's `DEMO_MERCHANTS` JSON string instead. Do not copy local keys to AWS.

### Enable Plaid Sandbox for the local merchant demo

The Plaid bridge is only available in simulation mode (`DEPOSIT_SIMULATION=true`); leave it disabled in the publicly accessible AWS deployment. For the local test, obtain your Sandbox credentials from the Plaid Dashboard and allow the redirect URI `http://localhost:8080/merchant-settings`. The bridge secret must be identical in both application secrets. Preserve the existing encryption key if one already exists; rotating it would prevent access to stored encrypted tokens.

Edit `run/local-secrets/app.env` in your local editor:

```dotenv
PLAID_CLIENT_ID=REPLACE_WITH_SANDBOX_CLIENT_ID
PLAID_SANDBOX_SECRET=REPLACE_WITH_SANDBOX_SECRET
PLAID_DEMO_BRIDGE_SECRET=REPLACE_WITH_BRIDGE_SECRET
OPEN_BANKING_ENCRYPTION_KEY=REPLACE_WITH_EXISTING_OR_NEW_ENCRYPTION_KEY
```

Use `openssl rand -hex 32` to generate a bridge secret if you have never configured one, and `openssl rand -base64 32` to generate a new encryption key only if one does not already exist. In `run/local-secrets/demo.env`, set `DEMO_BRIDGE_SECRET` to the same bridge value as `PLAID_DEMO_BRIDGE_SECRET` in `app.env`. Preserve the existing `DEMO_MERCHANTS` value and all unrelated credentials.

```bash
(
  set -e
  set -o pipefail
  for name in app demo; do
    if grep -q '=REPLACE_' "run/local-secrets/$name.env"; then
      echo "Replace the placeholders in $name.env first"
      exit 1
    fi
    kubectl --context k3d-clearledger-local -n clearledger create secret generic "clearledger-$name" \
      --from-env-file="run/local-secrets/$name.env" --dry-run=client -o yaml | \
      kubectl --context k3d-clearledger-local apply -f -
  done
)
kubectl --context k3d-clearledger-local -n clearledger rollout restart deployment/server deployment/worker deployment/demo
for app in server worker demo; do
  kubectl --context k3d-clearledger-local -n clearledger rollout status deployment/"$app" --timeout=300s || exit 1
done
```

Configure a synthetic Spanish EUR receiving account in Merchant settings. For the full Plaid test workflow, see [the development guide](../docs/development.md#run-the-testing-app). No rebuild or migration is needed for these secret changes.

If a server or worker reports `REDIS_PORT must be a valid TCP port`, verify the ConfigMap contains the numeric port, not a Kubernetes-generated service URL. The base disables service links for both deployments; for an already-running older configuration, patch the ConfigMap then restart the affected deployments:

```bash
kubectl --context k3d-clearledger-local -n clearledger patch configmap clearledger-config \
  --type merge -p '{"data":{"REDIS_PORT":"6379"}}'
kubectl --context k3d-clearledger-local -n clearledger rollout restart deployment/server deployment/worker
```

After testing, stop the port forwards with Ctrl-C. Destroy the local cluster only when you no longer need its data:

```bash
k3d cluster delete clearledger-local
```

## 11. Legacy Floci cleanup (one time)

Do not run the new AWS Terraform destroy to clean Floci. It uses a different backend and real AWS credentials. The previous committed configuration is preserved on branch `codex/terraform-floci` (PR #9). If old local files were moved during this refactor, the ignored backup is in `run/legacy-floci/`. Preserve local emulator state and backend configuration until cleanup succeeds.

Before destruction, inspect containers using `docker compose ls`, `docker ps -a` and `docker volume ls`. For the exact old stack, return to its original committed branch in a separate checkout with its original backend/state and use that revision's documented commands. Inspect its Floci-only Terraform plan/state and confirm dummy credentials and localhost endpoint. Destroy that stack's resources before removing its Compose project and named volumes; review the plan and volume list first. Never run `docker system prune --volumes` or remove shared application volumes. If the old emulator is unavailable, inspect and remove only its known dedicated Compose volumes with explicit approval. Do not delete the backup until you have verified cleanup.

If the preserved local backup exists, the following inspection uses only the old emulator's endpoints and placeholder credentials. The backup layout keeps the old relative modules intact.

```bash
(
  set -e
  unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_SESSION_TOKEN AWS_WEB_IDENTITY_TOKEN_FILE AWS_ROLE_ARN
  export AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test
  export AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null
  export AWS_EC2_METADATA_DISABLED=true AWS_ENDPOINT_URL=http://localhost:4566
  export AWS_REGION=eu-west-3 TF_VAR_account_id=000000000000 TF_VAR_region=eu-west-3
  LEGACY=run/legacy-floci
  docker compose -f "$LEGACY/floci/compose.yaml" ps
  aws --endpoint-url http://localhost:4566 sts get-caller-identity
  terraform -chdir="$LEGACY/environments/local" init -reconfigure -backend-config=backend.hcl
  terraform -chdir="$LEGACY/environments/local" state list
  terraform -chdir="$LEGACY/environments/local" plan -destroy -out=cleanup.tfplan
  terraform -chdir="$LEGACY/environments/local" show cleanup.tfplan
  # Only after reviewing the plan and confirming these are disposable Floci resources:
  # terraform -chdir="$LEGACY/environments/local" apply cleanup.tfplan
)
```

After reviewing and successfully destroying the legacy resources, inspect the dedicated `clearledger-floci_data` volume first. If it contains only disposable emulator data, `docker compose -f run/legacy-floci/floci/compose.yaml down --volumes` removes the named Floci project and its volume. This cannot be undone. Do not run that command against the root application Compose project.
