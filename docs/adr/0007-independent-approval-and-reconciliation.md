# Track deposit approval and reconciliation independently

Keep the automatic approval that follows a verified bank match for eligible deposits. Record approval and reconciliation independently so an operator can approve a deposit without bank evidence and a later bank correction can flag reconciliation while preserving the original approval decision in history. This lets merchants continue to rely on automatic confirmation while seeing which deposits currently have valid bank evidence.

Preserve existing approval states and API behavior during rollout. Backfill reconciliation from recorded allocations and their evidence, then surface still-actionable disputes under the new investigation limits. Identify simulated receipts and Plaid Sandbox transactions by source in the audit history.
