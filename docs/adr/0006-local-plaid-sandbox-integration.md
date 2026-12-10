# Keep Sandbox transaction posting with ClearLedger’s Plaid connection

Plaid adds test transactions to a specific Sandbox Item, and ClearLedger reconciles transactions from the Item connected to the receiving account. The separate local demo app calls an opt-in Sandbox endpoint in ClearLedger to post a transaction and request a sync. ClearLedger keeps ownership of the Item credential and uses its existing worker for reconciliation.
