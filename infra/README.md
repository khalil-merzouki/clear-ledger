# ClearLedger infrastructure

Terraform provisions infrastructure; Kustomize deploys ClearLedger. The existing root `compose.yaml` remains the application development workflow. This infrastructure workflow is separate. **Only the local environment is intended to be deployed in this phase.** Staging and production are configuration templates for real AWS accounts, not an instruction to create billable resources.

## Architecture

```mermaid
flowchart LR
    Client --> Entry[Local port-forward / AWS ALB]
    Entry --> View[React + Nginx]
    Entry --> Demo[Demo]
    View --> API[NestJS API]
    Demo --> API
    API --> DB[(RDS PostgreSQL)]
    API --> Redis[(ElastiCache Redis)]
    Worker[BullMQ Worker] --> Redis
    Worker --> DB
    API --> S3[(S3 proofs)]
    Worker --> S3
    Worker --> Scanner[ClamAV]
    ESO[External Secrets Operator] --> SM[Secrets Manager]
    ESO --> Secret[Kubernetes Secrets]
    Secret --> API
    Secret --> Worker
    Migration[Goose Job] --> DB
    ECR[ECR immutable images] --> API
    ECR --> Worker
    ECR --> View
    ECR --> Demo
    ECR --> Migration
```

| Environment  | AWS provider                     | Network                              | Kubernetes                                | Data services                             | State                   |
| ------------ | -------------------------------- | ------------------------------------ | ----------------------------------------- | ----------------------------------------- | ----------------------- |
| `local`      | Floci only, loopback             | `10.0.0.0/16`, two AZs, emulated NAT | k3s via EKS, one node                     | RDS/Redis emulation                       | Floci S3                |
| `staging`    | AWS, restricted account          | `10.10.0.0/16`, two AZs, one NAT     | EKS managed node group, one node          | Single-AZ RDS, one Redis node             | Dedicated AWS S3 bucket |
| `production` | AWS, separate restricted account | `10.20.0.0/16`, two AZs, two NATs    | EKS managed group, 2–4 nodes; API HPA 2–5 | Multi-AZ RDS, 2 Redis nodes with failover | Dedicated AWS S3 bucket |

All environments use Paris (`eu-west-3`), public ingress subnets, private application subnets and isolated data subnets. Cloud RDS is encrypted, publicly inaccessible, with 7/14-day retention and production deletion protection. Cloud Redis uses TLS and a write-only auth token; local Redis is deliberately unauthenticated within the local Docker network. Floci cannot guarantee the same routing, security boundaries, scale or availability as AWS.

## Directory layout

- `terraform/modules/`: reusable modules, each with `main.tf`, `variables.tf`, `outputs.tf` and `versions.tf`. `stack` composes networking, IAM, EKS, data security groups, ECR, RDS, ElastiCache, S3, Secrets Manager and cloud workload identity.
- `terraform/environments/`: separate root modules, provider configuration, backend configuration and Terraform state for each environment. Provider configurations live only in environment roots.
- `floci/compose.yaml`: reproducible real-mode AWS emulator (pinned Floci 2.7.0); Docker socket access is required because Floci spins up k3s, PostgreSQL, Redis and the registry.
- `kubernetes/base/`: shared workloads. Goose is deliberately excluded from the application kustomization and has a separate Job.
- `kubernetes/overlays/`: local, staging, production and a cloud migration overlay. Cloud ingress domains and certificate values are placeholders until reviewed.
- `kubernetes/secrets/`: ESO SecretStore and two ExternalSecrets (API/worker vs demo), with remote secret paths isolated by environment.
- `scripts/`: local-only operational scripts. AWS CLI, Terraform, Kubernetes and registry commands are explicitly restricted to Floci; no ambient AWS credentials or Kubernetes context are used.

## Local quick start

Prerequisites: Docker/Compose v2 (Colima is supported if its Docker daemon is running), Terraform >=1.11, AWS CLI v2, kubectl, Helm 3 or 4, jq, Git, OpenSSL and Bash. Allow enough Docker VM memory for k3s, PostgreSQL, Redis, ClamAV and workloads (8 GB or more is a reasonable starting point). The Floci service mounts the Docker socket; run only a trusted image and never expose the emulator to public networks.

From the repository root:

```bash
# If a separate Floci CLI instance is using port 4566, stop it first.
docker compose -f infra/floci/compose.yaml up -d

# Manually invoke initial state setup; creates a versioned private bucket
# and verifies that conditional S3 writes can implement an exclusive lock.
./infra/scripts/setup-state.sh

# These commands use the local root and dummy AWS credentials exclusively.
./infra/scripts/terraform-local.sh plan
./infra/scripts/terraform-local.sh apply

# Export a dedicated local admin kubeconfig, never changing ~/.kube/config.
./infra/scripts/kubeconfig.sh

# Clean checkout: tag by Git commit, optionally add semantic release tag.
./infra/scripts/build-images.sh
# While actively developing with uncommitted changes, use a unique dev tag:
# ALLOW_DIRTY=1 ./infra/scripts/build-images.sh
# On a clean checkout: RELEASE_VERSION=v0.1.0 ./infra/scripts/build-images.sh

# Populate local Secrets Manager and install/configure ESO (Helm chart 2.8.0).
./infra/scripts/configure-local.sh

# Apply Goose Job; wait for success before deploying workloads; run smoke tests.
./infra/scripts/deploy.sh
```

The local scripts use S3 native locking by default. If the lock probe explicitly reports unsupported conditional writes, use `./infra/scripts/setup-state.sh --dynamodb` **instead of** the native backend before provisioning anything. DynamoDB is a deprecated compatibility alternative documented by Floci. All clients sharing state must use the same locking mechanism; never change locking configuration while an operation is running. On a previously initialized state, follow Terraform's backend reconfiguration/migration instructions rather than deleting state.

Expose the local services in separate terminals:

```bash
kubectl --kubeconfig run/floci/kubeconfig -n clearledger port-forward svc/view 8080:80
kubectl --kubeconfig run/floci/kubeconfig -n clearledger port-forward svc/demo 4180:4180
kubectl --kubeconfig run/floci/kubeconfig -n clearledger port-forward svc/mailpit 8025:8025
```

The kubeconfig script discovers the running k3s container by the EKS API's published host port and verifies that its certificate authority matches the API response. It does not depend on Floci's internal container naming convention. If discovery fails, it prints the expected port and the containers attached to the local Floci network. Check that the EKS cluster is `ACTIVE` and real-mode Floci is running; do not destroy healthy infrastructure just to regenerate a kubeconfig.

Use `http://localhost:8080` (Ledger), `http://localhost:4180` (demo) and `http://localhost:8025` (Mailpit). The existing Nginx frontend serves the SPA and proxies `/api` to the internal `server` Service. The local demo merchant workspace is seeded by the application; the independent merchant integration demo defaults to an empty merchant list until configured with authorized demo credentials.

`configure-local.sh` uses the Floci Docker network IP and the RDS/Redis proxy ports returned by the AWS APIs, rather than `localhost` (which would point at the pod itself). Re-run configuration and deploy after recreating Floci so addresses and pods are refreshed. Floci S3, ECR and Secrets Manager are emulator services; do not insert production credentials. Optional sandbox integrations can be enabled by exporting `PLAID_CLIENT_ID`, `PLAID_SANDBOX_SECRET`, `OPEN_BANKING_ENCRYPTION_KEY`, `PLAID_DEMO_BRIDGE_SECRET`, `DEMO_BRIDGE_SECRET`, `DEMO_MERCHANTS`, and/or `OPENAI_API_KEY` with `PROOF_AI_PROVIDER=openai`; the default is simulation/manual review. Existing stored values are retained on reconfiguration unless explicitly overridden. Real external integrations can incur charges and must use sandbox/test data only.

```bash
./infra/scripts/validate.sh
```

Validates API readiness against PostgreSQL and Redis, sends a BullMQ smoke job, and writes/reads/deletes a uniquely named S3 test object. Goose's non-reversible baseline shares the existing application's migration history. Kubernetes sets `DATABASE_MIGRATION_MODE=external`; the server and worker check all expected baseline versions instead of modifying schema on startup. Compose retains the original startup migration behavior. Future migrations must be added explicitly to Goose and the application's expected schema history, with backward compatibility for rolling updates.

### Cleanup

```bash
# Destroys the local ClearLedger resources and data (not other environments).
./infra/scripts/destroy.sh --confirm-local
# Stop emulator, preserve its persistent state bucket and volume.
docker compose -f infra/floci/compose.yaml down
```

Do not remove the emulator volume or S3 state before destroying the managed infrastructure. State is tied to the **local Terraform root** and the `infrastructure/terraform.tfstate` key. Running Terraform from the wrong root can report “no changes” despite resources elsewhere. Never use global Docker prune to clean up Floci. To erase the state bucket and all persisted local emulator data permanently, only after verified destroy, explicitly remove this Compose project's volume with `docker compose -f infra/floci/compose.yaml down -v`. This is optional and destructive.

## Staging and production: preparation only

The AWS roots require actual distinct account IDs, restricted administrator CIDRs, a Redis token supplied via `TF_VAR_redis_auth_token` (ephemeral/write-only), and an official AWS Load Balancer Controller IAM policy JSON path matching the controller version. They deliberately have no usable backend/account values committed. There are no automatic cloud apply scripts. Before a future cloud deployment:

1. Select the intended AWS account/profile and remove all Floci endpoint variables. Check `aws sts get-caller-identity`; do not reuse emulator credentials. Use the corresponding environment folder. Copy `terraform.tfvars.example` to `terraform.tfvars` and `backend.hcl.example` to `backend.hcl`; fill the real account ID, approved administrator CIDRs, state bucket and downloaded official controller IAM policy path. Use separately owned encrypted, versioned, private AWS state buckets and native S3 locking. Seed each bucket manually with AWS CLI in its respective account before `terraform init -backend-config=backend.hcl`. Review a plan before any future apply. Do not copy the local state or its backend to AWS.
2. Provision RDS application/migration credentials securely using the RDS-managed master secret (`db_master_secret_arn` output) and a private admin connection. Do not use the master user as the runtime application user. Populate the environment's Secrets Manager JSON secret named by `secret_name`: `DATABASE_URL`, `REDIS_PASSWORD`, `AUTH_CODE_SECRET`, `SMTP_URL`, `OPENAI_API_KEY`, `PLAID_CLIENT_ID`, `PLAID_SANDBOX_SECRET`, `OPEN_BANKING_ENCRYPTION_KEY`, `PLAID_DEMO_BRIDGE_SECRET`, `DEMO_BRIDGE_SECRET`, `DEMO_MERCHANTS`. Empty strings are allowed for unused optional integrations. Use the same Redis token supplied via Terraform. Use a valid external SMTP relay, HTTPS origin, a strong auth code secret and tested SSL settings. For RDS, use a connection URL ending in `?sslmode=verify-full&sslrootcert=/etc/clearledger/rds/global-bundle.pem` (encode special password characters). Obtain the official [RDS trust bundle](https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem), review it, and create `rds-ca` ConfigMap in the `clearledger` namespace using `kubectl create configmap rds-ca --from-file=global-bundle.pem`. Both the application and cloud Goose overlay mount it. Use TLS with certificate verification for Redis. Real secrets must not be added to Terraform state, Git or shell history.
3. Install AWS Load Balancer Controller via Helm per the [official instructions](https://docs.aws.amazon.com/eks/latest/userguide/lbc-helm.html). Use the Terraform-generated `alb_role` with its service account `kube-system/aws-load-balancer-controller` via IRSA (not the Pod Identity variant of the guide). Set the EKS cluster name, region and `vpc_id` outputs. Install External Secrets Operator with the `secrets_role` annotation on service account `external-secrets/external-secrets`. Apply the corresponding `kubernetes/secrets/overlays/` directory, then wait for both ExternalSecrets to be Ready. Annotate the `clearledger/app` service account with the `app_role` output before deploying. Production Terraform also provisions the Metrics Server EKS add-on; install [Cluster Autoscaler](https://github.com/kubernetes/autoscaler/tree/master/cluster-autoscaler/charts/cluster-autoscaler) using `autoscaler_role`, service account `kube-system/cluster-autoscaler`, a version matching Kubernetes, and the `autoscaling_group_names` output (min 2, max 4). Verify metrics, controller health and RBAC before enabling traffic.
4. Copy the appropriate `kubernetes/overlays/<environment>/config.env.example` outside Git, populate from Terraform outputs and approved public DNS names, and create `clearledger-config` ConfigMap (`kubectl -n clearledger create configmap clearledger-config --from-env-file=<file> --dry-run=client -o yaml | kubectl apply -f -`). Replace the Ingress placeholder ACM certificate ARN and both hostnames in an environment-specific release overlay; configure corresponding DNS records. AWS ACM certificates must cover the selected domains. Do not create public HTTP-only or unrestricted admin endpoints.
5. Build each Docker target (`server`, `view`, `demo`, `migrations`) once using the cloud node architecture (AMD64 or a multi-architecture manifest). Tag with commit SHA and release version, store in ECR, and promote the same digest to the production registry (verify digest in the target account). The local script is not a cloud release pipeline. In a release Kustomization reference the environment overlay and set `images` for `clearledger-server`, `clearledger-view`, `clearledger-demo`, each as `{name, newName, digest}`. Use another release Kustomization referencing `kubernetes/overlays/cloud-migrations` with `clearledger-migrations` image digest. Do not apply a placeholder image or certificate ARN.
6. Run and wait for the migration Job before the application rollout. If the Job fails, stop. Apply the release overlay, wait for deployments, test readiness and queue/storage connectivity, then enable traffic. Secret/config changes require a pod rollout because they are injected as environment variables. Production backups, S3 noncurrent version retention/deletion policy, alerting, cost budgets, fault recovery, database user grants, TLS and scaling must be verified before public use.

No AWS deployment, DNS configuration or real cloud secrets are performed by this branch. The local CI/CD setup is described in [CI/CD](../docs/ci-cd.md).

## Validation and references

Run `terraform fmt -check -recursive infra/terraform`, then `terraform init -backend=false` and `terraform validate` in each root (no cloud resources created by these checks). Render each Kubernetes overlay with `kubectl kustomize`. Run `goose -dir apps/clear-ledger-server/migrations validate`, `pnpm lint`, `pnpm typecheck`, `pnpm --filter clear-ledger-server test` and `pnpm --filter clear-ledger-demo test`. For an end-to-end check, run the local quick start and `validate.sh`. The baseline test exercises the actual SQL on embedded PostgreSQL, but it does not replace a real Goose Job run.

Official documentation:

- [Floci Terraform/provider and backend](https://floci.io/floci/getting-started/terraform/)
- [Floci EKS/k3s, ECR mirror and endpoint configuration](https://floci.io/floci/services/eks/)
- [Floci ECR](https://floci.io/floci/services/ecr/), [RDS](https://floci.io/floci/services/rds/) and [ElastiCache](https://floci.io/floci/services/elasticache/)
- [Floci storage persistence](https://floci.io/floci/configuration/storage/)
- [Terraform S3 backend locking](https://developer.hashicorp.com/terraform/language/backend/s3)
- [External Secrets AWS provider and custom endpoints](https://external-secrets.io/latest/provider/aws-access/)
- [AWS EKS load balancer controller](https://docs.aws.amazon.com/eks/latest/userguide/aws-load-balancer-controller.html)
- [EKS Metrics Server](https://docs.aws.amazon.com/eks/latest/userguide/metrics-server.html)
