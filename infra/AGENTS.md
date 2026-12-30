# Infrastructure checks

Use the existing Terraform AWS provider modules and Kustomize. Local operations must only target the dedicated Floci Compose stack; never provision real AWS environments during repository tests.

After changes, run `terraform fmt -check -recursive infra/terraform`, initialize with `-backend=false` and run `terraform validate` in all three environment roots, render all Kustomize overlays with `kubectl kustomize`, syntax-check every deployment script using `bash -n`, and run `bash infra/scripts/tests/k3s-container.sh`. Run Prettier on YAML/Markdown, `pnpm lint`, and relevant application tests. When Docker is available, follow `infra/README.md` to deploy and validate local infrastructure. Do not deploy staging or production to test changes.
