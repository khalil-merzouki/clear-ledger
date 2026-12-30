# ClearLedger Deploy (private)

Copy this directory's contents, including `.github`, into `khalil-merzouki/clear-ledger-deploy` on its default `main` branch. Keep the repository private; grant no untrusted collaborators Actions or write permissions. Register only the isolated Lima Linux ARM64 runner with the `clearledger-local` label. The public source workflow dispatches this workflow with only a run ID, attempt and SHA. It verifies a successful `local-dev` workflow and image attestations before the local job begins. App credentials never enter the self-hosted runner.

See the source repository's `docs/ci-cd.md` for exact app permissions and setup. Do not run deployment workflows sourced from PRs or arbitrary branches. To retry a failed deployment, use **Run workflow** from `main` with the same successful source run, attempt and SHA, while it remains the latest `local-dev` commit. If the images or references have expired, rerun the source workflow from the latest commit.
