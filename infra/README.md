# ClearLedger infrastructure

This is a **disposable AWS learning sandbox**, not a production deployment. Docker Compose remains the day-to-day local workflow. Optional k3d uses the same Kubernetes workloads without AWS or Floci. See [COMMANDS.md](COMMANDS.md) for all operations, including cleanup.

## Architecture

```mermaid
flowchart TD
  U[Browser] --> CF[CloudFront HTTPS]
  CF --> ALB[Internal ALB / VPC origin]
  subgraph AWS private subnets
    ALB --> V[View / Nginx]
    ALB --> D[Demo]
    V --> A[API]
    D --> A
    A --> PG[(PostgreSQL)]
    A --> R[(Redis)]
    R --> W[Worker]
    W --> PG
    W --> S[SeaweedFS]
    W --> C[ClamAV]
    E[External Secrets Operator] --> KS[Kubernetes secrets]
    KS --> A
    KS --> W
    KS --> D
    PG --> PVC[EBS PVCs]
    R --> PVC
    S --> PVC
  end
  SM[AWS Secrets Manager] --> E
  ER[ECR] --> A
  W --> NAT[NAT gateway / external APIs]
```

- Terraform owns one VPC (two AZs, private subnets, one NAT gateway), EKS with one managed x86-64 worker, ECR, internal ALB, target groups, two CloudFront distributions, Secrets Manager resource metadata and IAM.
- The two generated CloudFront URLs preserve the existing root-based admin and demo applications without custom domains. Both use the same private ALB and VPC origin; CloudFront adds a routing header. Caching is disabled for all responses. HTTPS terminates at CloudFront; the private origin uses HTTP.
- EKS standard support only; change the Kubernetes minor version as AWS support evolves. The worker starts at t3.large; check actual memory/CPU, especially ClamAV and system controllers. Single node/AZ workloads are not highly available.
- Pod Identity provides credentials to ESO, the EBS CSI driver and AWS Load Balancer Controller. The application uses SeaweedFS S3-compatible credentials, not AWS credentials. TargetGroupBinding attaches services to Terraform-owned targets.
- Kubernetes Secrets are synchronized by ESO from three sandbox secrets. Terraform never reads or sets secret values. Local k3d uses Git-ignored `.env` files imported with `kubectl create secret --from-env-file`, without ESO or AWS. Mailpit is internal and only accessible by authorized kubectl port-forward. Do not process real financial data.
- The database, Redis and SeaweedFS use PVCs, not managed AWS data services. AWS gp3 volumes are encrypted and deleted on release. The app code remains portable. Local k3d uses its own default storage class.
- One S3 remote state bucket and account budget are bootstrapped separately and retained for subsequent sessions. The sandbox's ECR repositories, images, secrets, volumes and infrastructure are disposable. No scheduled destruction, CI/CD, GCP or Azure configuration.
- Live integrations can be enabled by providing sandbox credentials. The application implements AI execution budgets and quotas, but destroying the database resets stored usage counters. Use a dedicated API project/key with independent provider-side monitoring. Never expose real payment or banking credentials. CloudFront is public; application login is the access boundary, not a WAF or IP restriction.
- CloudFront creation and teardown can be slow. Its origin response timeout is 60 seconds; verify long-running streaming responses during the first AWS deployment.

## Structure

| Location                   | Responsibility                                    |
| -------------------------- | ------------------------------------------------- |
| terraform/                 | Single Terraform root with pinned VPC/EKS modules |
| kubernetes/base/           | Workloads, dependencies, migrations               |
| kubernetes/overlays/local/ | k3d application deployment                        |
| kubernetes/overlays/aws/   | AWS bindings and EBS storage class                |
| kubernetes/secrets/base/   | ESO SecretStore and ExternalSecrets               |
| COMMANDS.md                | Reproducible manual workflow                      |

The first AWS deployment must be reviewed and explicitly authorized separately. No production data, no always-on deployment.
