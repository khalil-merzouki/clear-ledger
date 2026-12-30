# Floci AWS emulator

Start the dedicated local emulator with `docker compose -f infra/floci/compose.yaml up -d` from the repository root. See [the infrastructure guide](../README.md) for S3 state setup, Terraform, EKS, image deployment and cleanup. The emulator is bound to loopback; Docker socket access is needed for container-backed services. Data persists in this Compose project's named volume. Do not remove it before Terraform destroy.
